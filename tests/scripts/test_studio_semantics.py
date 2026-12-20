"""Verify both Studio source views with the installed Lua CLI and real KAG grammar."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "tests/fixtures/studio"
sys.path[:0] = [str(ROOT / "scripts"), str(FIXTURES)]
from caesura_build import find_lua
import stress

OUTLINE = "scripts/studio_scene_outline.lua"
SERVICE = "editor/professional/kag-service.lua"
MAIN = "assets/script/main.ks"
ROUTE = "assets/script/route.ks"


def run(entry, source, method="semantics"):
    return subprocess.run([find_lua(), "-E", entry, *([method] if method else [])],
                          cwd=ROOT, input=source, capture_output=True, timeout=30)


class StudioSemantics(unittest.TestCase):
    def report(self, source):
        wire = source.encode("utf-8")
        first, second = (run(entry, wire) for entry in (OUTLINE, SERVICE))
        for response in (first, second):
            self.assertEqual(response.returncode, 0, response.stderr[:500])
        self.assertEqual(first.stdout, second.stdout)
        actual = json.loads(first.stdout)
        self.assertEqual(actual["schema"], 1)
        display = source.removeprefix("\ufeff").replace("\r\n", "\n").replace("\r", "\n").encode("utf-8")
        self.assertEqual(actual["bytes"], len(display))
        tokens = actual["tokens"]
        for index, token in enumerate(tokens, 1):
            self.assertEqual(token["token"], index)
            self.assertTrue(0 <= token["start"] < token["end"] <= len(display), token)
            if index > 1:
                self.assertLessEqual(tokens[index - 2]["end"], token["start"])
        for field in ("definitions", "edges", "assets", "exits", "issues"):
            for item in actual[field]:
                self.assertTrue(0 < item["token"] <= len(tokens), item)
                token = tokens[item["token"] - 1]
                self.assertEqual(token["cmd"], item["cmd"])
                self.assertTrue(token["start"] <= item["start"] < item["end"] <= token["end"], item)
                self.assertEqual(display[item["start"]:item["end"]].decode(), item["expected"])
        return actual

    def play(self, main, route, provider="native"):
        files = {MAIN: "*main\n[set var=f.hits value=0]\n" + main, ROUTE: route}
        fixture = FIXTURES / "semantics/runner.lua"
        with tempfile.TemporaryDirectory(prefix="studio-semantic-") as private:
            if provider == "native":
                for path, source in files.items():
                    dest = Path(private) / path
                    dest.parent.mkdir(exist_ok=True, parents=True)
                    dest.write_bytes(source.encode())
            played = subprocess.run([find_lua(), "-E", fixture, ROOT.as_posix(), provider],
                                    cwd=private, input=json.dumps(files).encode(),
                                    capture_output=True, timeout=15)
        self.assertEqual(played.returncode, 0, (played.stdout[-500:], played.stderr[-600:]))
        return json.loads(played.stdout.split(b"STUDIO-RUNNER ")[-1])

    def test_unclosed_if_diagnostics_use_semantic_offsets_without_duplicates(self):
        def issues(source):
            reply = run(SERVICE, source.encode(), "diagnostics")
            self.assertEqual(reply.returncode, 0, reply.stderr)
            return json.loads(reply.stdout)

        source = '\ufeff; 破损\r\n*surviving\r\n[ch text="雨 🚆"] [if exp="true"]\r\n[ if exp="true"]'
        display = source.lstrip("\ufeff").replace("\r\n", "\n").encode()
        starts = [row["start"] for row in self.report(source)["issues"] if row["kind"] == "syntax"]
        seen = []
        for row in issues(source):
            self.assertIn("endif", row["message"])
            self.assertEqual(row["severity"], 1)
            seen.append(sum(map(len, display.splitlines(keepends=True)[:row["line"] - 1])) + row["col"] - 1)
        self.assertEqual(seen, starts)
        self.assertEqual(issues(source + "[endif][endif]"), [])
        malformed = issues('[if exp="f.flag &&"]\n[bad attr=')
        self.assertEqual(sorted((row["line"], row["col"]) for row in malformed), [(1, 1), (2, 1)])
        self.assertTrue(any("does not compile" in issue["message"] for issue in malformed))
        self.assertTrue(any("parse stream stopped" in issue["message"] for issue in malformed))
        opaque = '; [if exp="true"]\n[ch text=[=[literal [if exp="true"]]=]]\n[iscript]\n-- [if exp="true"]\n[endscript]'
        self.assertEqual(issues(opaque), [])

    def test_qualified_labels_keep_full_file_but_span_only_the_bare_name(self):
        report = self.report('*here\n[jump target="第 二幕/站台.ks::*here"]'
                             '[call route.ks::*go][link storage=[=[route.ks::*go]=]]'
                             '[select][sel target="assets/script/route.ks::*go"][endselect]')
        self.assertTrue(report["complete"], report["issues"])
        self.assertEqual([(e["kind"], e["target"], e["path"], e["expected"])
                          for e in report["edges"] if e["kind"] != "next"], [
            ("jump", "第 二幕/站台.ks::*here", "assets/script/第 二幕/站台.ks", "here"),
            ("call", "route.ks::*go", ROUTE, "go"), ("link", "route.ks::*go", ROUTE, "go"),
            ("choice", ROUTE + "::*go", ROUTE, "go"),
        ])
        self.assertTrue(all(e["mode"] == "label" for e in report["edges"]))

    def test_runtime_qualified_jump_link_and_choice_skip_the_prelude(self):
        other = '[set var=f.prelude value=1]\n*ok\n[inc var=f.hits by=1]'
        for provider in ("native", "web"):
            for command in ('[jump target="route.ks::*ok"]', '[goto route.ks::*ok]',
                            '[link route.ks::*ok]', '[button target="assets/script/route.ks::*ok"][endbutton]',
                            '[select][sel target="assets/script/route.ks::*ok"][endselect]'):
                with self.subTest(provider=provider, command=command):
                    played = self.play(command + '\n[set var=f.fallthrough value=1]\n[end]', other, provider)
                    self.assertEqual(played["opened"], [MAIN, ROUTE])
                    self.assertEqual(played["result"], {"hits": 1})
                    self.assertEqual((played["scene"], played["alias"]), (ROUTE, ROUTE))

    def test_runtime_qualified_call_returns_to_caller_after_restore(self):
        main = ('[call target="route.ks::*ok"]\n[inc var=f.returned by=1]\n[end]')
        for ending in ("\n[return]", ""):
            for provider in ("native", "web"):
                with self.subTest(ending=ending, provider=provider):
                    other = ('[set var=f.prelude value=1]\n*ok\n[save slot=4]\n[inc var=f.hits by=1]' + ending)
                    played = self.play(main, other, provider)
                    self.assertEqual(played["result"], {"hits": 1, "returned": 1})
                    self.assertEqual(played["restored"], played["result"])
                    self.assertEqual(played["saved"], {"scene": ROUTE, "token": 4, "caller": MAIN})
                    self.assertEqual(played["frames"], 0)
                    self.assertEqual(played["label"], 1)
                    for key in ("scene", "alias", "restored_scene", "restored_alias"):
                        self.assertEqual(played[key], MAIN)

    def test_unknown_or_macro_only_destinations_never_publish_the_candidate(self):
        for kind in ("jump", "call", "link"):
            for route in ('*different\n[set var=f.wrong value=1]',
                          '*absent\n[set var=f.wrong value=1]\n*absent\n[end]',
                          '[macro name=unsafe]\n*absent\n[set var=f.wrong value=1][endmacro]',
                          '[macro name=point][label name="%dest%"][set var=f.wrong value=1]'
                          '[endmacro][point dest=absent]\n[end]'):
                with self.subTest(kind=kind, route=route):
                    played = self.play(f'[{kind} route.ks::*absent]\n[set var=f.local value=1][end]', route)
                    self.assertEqual(played["opened"], [MAIN, ROUTE])
                    self.assertEqual(played["result"], {"local": 1, "hits": 0})
                    self.assertEqual(played["frames"], 0)
                    self.assertEqual((played["scene"], played["alias"]), (MAIN, MAIN))
                    self.assertTrue(played["same_labels"] and played["same_layers"] and played["same_history"])
        missing = self.play('[button target=assets/script/route.ks::*missing][endbutton]', '*other\n[inc var=f.hits]')
        self.assertEqual(missing["reason"], "label-not-found")
        self.assertEqual(missing["result"]["hits"], 0)
        self.assertEqual(missing["scene"], MAIN)

    def test_qualified_entry_uses_the_compiled_index_after_macro_expansion(self):
        route = ('[macro name=twice][set var=f.wrong value=1][set var=f.wrong2 value=1]'
                 '[endmacro][twice]\n*ok\n[inc var=f.hits by=1]\n[return]')
        played = self.play('[call route.ks::*ok]\n[end]', route)
        self.assertEqual(played["entry"], 7)
        self.assertEqual(played["result"], {"hits": 1})
        self.assertEqual(played["entered"], ROUTE)
        self.assertEqual(played["scene"], MAIN)
        branch = self.play('[macro name=branch][jump target="%dest%::*ok"][endmacro][branch dest=route.ks]', route)
        self.assertEqual(branch["result"], {"hits": 1})
        self.assertEqual(branch["scene"], ROUTE)

    def test_unavailable_link_or_empty_inline_stream_does_not_clear_old_scene(self):
        for command in ('link missing.ks', 'link route.ks', 'call route.ks'):
            with self.subTest(command=command):
                played = self.play(f'[{command}]\n[set var=f.returned value=1]\n[end]', "")
                self.assertEqual(played["scene"], MAIN)
                self.assertEqual(played["result"], {"hits": 0, "returned": 1})
                self.assertTrue(played["same_labels"] and played["same_layers"] and played["same_history"])

    def test_serialized_chapters_preserve_source_label_identity(self):
        main = '[call route.ks::*ok]\n[end]'
        for provider in ("web", "legacy"):
            with self.subTest(provider=provider):
                simple = self.play(main, '*ok\n[inc var=f.hits by=1]\n[return]', provider)
                self.assertEqual(simple["result"], {"hits": 1})
                macro = '[macro name=point][label name="%dest%"][inc var=f.hits by=1][endmacro]'
                generated = self.play(main, macro + '[point dest=ok]\n[return]', provider)
                self.assertEqual(generated["result"], {"hits": 0})
        explicit = self.play(main, macro + '*ok\n[inc var=f.hits by=1]\n[return]', "web")
        self.assertEqual(explicit["result"], {"hits": 1})

    def test_invalid_qualified_targets_are_rejected_before_any_load(self):
        invalid = ("bad.ks::x", "route.ks::*1a", "route.ks::*a::*b", "route.ks::*a.ks",
                   "route.ks::*", "../route.ks::*ok", "/route.ks::*ok", "a/./route.ks::*ok",
                   "a//route.ks::*ok", "a\\route.ks::*ok", "x:route.ks::*ok")
        script = "\n".join(f'[jump target="{target}"]' for target in invalid)
        self.assertEqual([e["mode"] for e in self.report(script)["edges"]], ["invalid"] * len(invalid))
        played = self.play(script + "\n[end]", '*ok\n[inc var=f.hits]')
        self.assertEqual(played["opened"], [MAIN])
        local = self.play('[jump storage="route.ks" target="*local"]\n[end]\n*local\n[inc var=f.hits by=1]', '')
        self.assertEqual(local["opened"], [MAIN])
        self.assertEqual(local["result"], {"hits": 1})

    def test_spans_cover_only_effective_names_and_files(self):
        source = ('\ufeff; [jump *comment]\r\n*entry\r\n'
                  '[ch text="中文 🚂 *wrong"][call storage="side.ks" target=\'*start\']'
                  '[jump target=*shadow target=[=[*start]=]]\n*start\n'
                  '[goto label="第 二幕/站台.ks" storage="ignored.ks"]\n'
                  '[label name="next"][call "chapter.ks"][return]\n')
        result = self.report(source)
        self.assertTrue(result["complete"])
        self.assertEqual([d["name"] for d in result["definitions"]], ["entry", "start", "next"])
        self.assertEqual([d["expected"] for d in result["definitions"]], ["entry", "start", "next"])
        edges = result["edges"]
        self.assertEqual([(e["kind"], e["from"], e["target"], e["expected"]) for e in edges], [
            ("next", None, "*entry", "entry"),
            ("call", "*entry", "*start", "start"),
            ("jump", "*entry", "*start", "start"),
            ("jump", "*start", "第 二幕/站台.ks", "第 二幕/站台.ks"),
            ("call", "*next", "chapter.ks", "chapter.ks"),
        ])
        self.assertEqual(edges[1]["name"], "start")
        self.assertEqual(edges[3]["path"], "assets/script/第 二幕/站台.ks")
        self.assertEqual(result["exits"][0]["cmd"], "return")

    def test_runtime_path_rules_and_choices(self):
        for command, mode, path in (
            ("jump story.ks", "file", "assets/script/story.ks"),
            ("call storage=assets/script/story.ks", "file", "assets/script/assets/script/story.ks"),
            ("link side.ks", "file", "assets/script/side.ks"),
            ("link *local", "invalid", None),
            ("call missing", "invalid", None),
            ("jump ../escape.ks", "invalid", None),
            ("jump ./story.ks", "invalid", None),
            ("call a//route.ks", "invalid", None),
            ("link a/./route.ks", "invalid", None),
            ("jump side.ks#next", "invalid", None),
            ("button storage=assets/script/route.ks", "file", "assets/script/route.ks"),
            ("button storage=route.ks", "invalid", None),
            ('jump storage="elsewhere.ks" target="*local"', "label", None),
        ):
            with self.subTest(command=command):
                text = f"[{command}]" + ("[endbutton]" if command.startswith("button") else "")
                edge, = self.report(text)["edges"]
                self.assertEqual(edge["mode"], mode)
                self.assertEqual(edge.get("path"), path)
        report = self.report('[select][sel *a text="a"][sel target="*b" text="b"][endselect]\n*a\n[end]\n*b\n[stop]')
        self.assertEqual([e["kind"] for e in report["edges"]], ["choice", "choice"])
        self.assertEqual([(x["cmd"], x["from"]) for x in report["exits"]], [("end", "*a"), ("stop", "*b")])

    def test_conditions_have_a_possible_fallthrough(self):
        result = self.report('[if exp="f.flag"][jump *yes][else][end][endif]\n*yes\n[stop]')
        branch, following = result["edges"]
        self.assertTrue(branch["conditional"])
        self.assertEqual(following["kind"], "next")
        self.assertTrue(following.get("conditional"))
        self.assertTrue(result["exits"][0]["conditional"])
        self.assertFalse(result["exits"][1].get("conditional", False))
        for block in ('[if exp="f.flag"][end][endif]', '[button target=*a cond="f.flag"][endbutton]'):
            with self.subTest(block=block):
                fallback = self.report(block + "\n*a\n[stop]")["edges"][-1]
                self.assertEqual(fallback["kind"], "next")
                self.assertTrue(fallback.get("conditional"))

    def test_choice_caption_and_condition_literals_have_their_own_byte_ranges(self):
        text = ('; 选项 🚆\n[select][sel caption="别名" text="重复" text=[=[再次 "启程"]=] '
                'target=assets/script/route.ks::*next cond=\'f.points >= 2\']'
                '[sel target=*local caption="🚂" cond=""][endselect]\n*local\n[stop]')
        first, second, *_ = self.report(text)["edges"]
        for link, caption, condition in ((first, '再次 "启程"', "f.points >= 2"), (second, '🚂', '')):
            for key, value in (("caption", caption), ("condition", condition)):
                span = link[key]
                self.assertEqual(span["expected"], value)
                self.assertEqual(text.encode()[span["start"]:span["end"]].decode(), value)
        plain = self.report("[button target=*next][endbutton]")["edges"][0]
        self.assertNotIn("caption", plain)
        self.assertNotIn("condition", plain)

    def test_cast_spans_follow_effective_dialogue_aliases_and_portrait_precedence(self):
        script = ('\ufeff*station\r\n[ch character="旧名" name="遥" text="第一句" message=ignored '
                  'voicefile="assets/voice/1.wav" sprite="" storage="assets/fg/雨.png"]\r\n'
                  '[ch character=春 message=[=[她说 "🚆"]=] voicefile=ignored voice="assets/voice/2.wav"]'
                  '[csp 夏 path=assets/fg/show.png file=ignored][csl 夏 x=10][csd 夏]'
                  '[sprite_swap speaker="夏" sprite=assets/fg/smile.png][text content="旁白"]')
        rows = self.report(script)["cast"]
        self.assertEqual([row["cmd"] for row in rows], ["ch","ch","csp","csl","csd","sprite_swap","text"])
        source = script[1:].replace("\r\n","\n").encode()
        for row in rows:
            self.assertEqual(row["from"], "*station")
            for key in ("speaker", "portrait", "voice", "text"):
                span = row.get(key)
                if span:
                    self.assertTrue(row["start"] <= span["start"] <= span["end"] <= row["end"])
                    self.assertEqual(source[span["start"]:span["end"]].decode(), span["expected"])
        self.assertEqual([r["speaker"]["expected"] for r in rows[:6]], ["遥","春","夏","夏","夏","夏"])
        self.assertEqual([r["text"]["expected"] for r in (rows[0],rows[1],rows[6])], ["第一句",'她说 "🚆"',"旁白"])
        self.assertEqual([r["portrait"]["field"] for r in (rows[0],rows[2],rows[5])], ["storage","path","sprite"])
        self.assertEqual([r["voice"]["field"] for r in rows[:2]], ["voicefile","voice"])

    def test_cast_is_read_only_in_macros_raw_text_and_dynamic_dialogue(self):
        script = ('[macro name=greet][ch name=Sec text=Hi][endmacro]\n'
                  '旁白 🚆\n"""长句\n下一行"""\n'
                  '[ch name="$f.actor" text="Hi"][ch name=Shi text="\u0024{f.name}"]'
                  '[iscript]os.exit(91) -- [ch name=unsafe text=no][endscript]\n[ch name=Shi text=""]')
        rows = self.report(script)["cast"]
        self.assertEqual(len(rows), 6)
        self.assertTrue(all(row.get("opaque") for row in rows[:-1]))
        self.assertEqual(rows[1]["text"]["expected"], "旁白 🚆")
        self.assertEqual(rows[2]["text"]["expected"], "长句\n下一行")
        self.assertFalse(rows[-1].get("opaque"))
        self.assertEqual(rows[-1]["text"]["expected"], "")
        large = self.report('*ok\n[ch name=Line text="' + "a" * 270000 + '"][end]')
        self.assertTrue(large["complete"])
        self.assertEqual(large["definitions"][0]["name"], "ok")
        self.assertNotIn("cast", large)

    def test_orphan_branches_do_not_enable_safe_rewrites(self):
        for block in ("[else]", "[elsif exp=1]", "[case 42]", "[default]", "[if exp=1][else][else][endif]"):
            with self.subTest(block=block):
                result = self.report(block + "\n*a\n[stop]")
                self.assertFalse(result["complete"])
                self.assertIn("syntax", [x["kind"] for x in result["issues"]])

    def test_too_large_index_has_one_located_issue_and_no_partial_claims(self):
        for text in ("*start\n" + "[p]" * 14000, "[" + "a" * 270000 + "]",
                     "[iscript]" + "字" * 90000 + "[endscript]", "[p]" * 650000):
            with self.subTest(prefix=text[:10]):
                result = self.report(text)
                self.assertFalse(result["complete"])
                self.assertEqual([i["kind"] for i in result["issues"]], ["limit"])
                self.assertEqual(len(result["tokens"]), 1)
                self.assertFalse(any(result[name] for name in ("definitions", "edges", "assets", "exits")))

    def test_opaque_blocks_and_ambiguity_are_never_silently_expanded(self):
        result = self.report((FIXTURES / "compat.ks").read_text(encoding="utf-8"))
        self.assertFalse(result["complete"])
        kinds = {x["kind"] for x in result["issues"]}
        self.assertTrue({"unknown", "lua", "macro", "duplicate", "dynamic"}.issubset(kinds), kinds)
        self.assertEqual(sum(item["name"] == "duplicate" for item in result["definitions"]), 2)
        real = [e for e in result["edges"] if e["kind"] != "next"]
        self.assertEqual([(e["mode"], e["target"]) for e in real],
                         [("label", "*forest"), ("dynamic", "$f.route")])
        opaque = self.report('[iscript]os.exit(77) -- [jump *no][endscript]\n'
                             '[macro name=visit][jump target="%dest%"][endmacro][visit dest="*next"]\n'
                             '""" [jump *not] """\n*next\n[custom target=*wrong]')
        self.assertFalse(opaque["complete"])
        self.assertFalse(any(e["mode"] == "label" and e["kind"] != "next" for e in opaque["edges"]))
        self.assertTrue(any(row["cmd"] == "visit" and row["kind"] == "macro" for row in opaque["issues"]))

    def test_media_uses_runtime_field_precedence_and_safe_exact_slices(self):
        source = ('[bg file="ignored.png" storage="assets/bg/雨 夜.png"]'
                  '[ch text="not.png" sprite="assets/fg/1.png" voice=assets/voice/1.wav]'
                  '[csp name=Mai][playbgm "assets/bgm/train.ogg"]'
                  '[preload type=audio path=" a.wav, b.wav,a.wav"]'
                  '[playse storage="$f.sound"][bg storage="../outside.png"]')
        rows = self.report(source)["assets"]
        self.assertEqual([(r["path"], r["expected"]) for r in rows[:5]], [
            ("assets/bg/雨 夜.png", "assets/bg/雨 夜.png"),
            ("assets/fg/1.png", "assets/fg/1.png"), ("assets/voice/1.wav", "assets/voice/1.wav"),
            ("assets/char/Mai.png", "Mai"), ("assets/bgm/train.ogg", "assets/bgm/train.ogg"),
        ])
        self.assertEqual([r["expected"] for r in rows[5:8]], ["a.wav", "b.wav", "a.wav"])
        self.assertEqual([r["preload"] for r in rows[5:8]], ["quoted"] * 3)
        bare = self.report('[preload type=texture path=a.png,b.png][preload type=texture path=one.png]')
        self.assertEqual([r["preload"] for r in bare["assets"]], ["bare", "bare", "single"])
        self.assertLess(rows[5]["start"], rows[7]["start"])
        self.assertEqual([r["mode"] for r in rows[-2:]], ["dynamic", "invalid"])

    def test_incomplete_syntax_keeps_valid_prefix_without_guessing_block_contents(self):
        for suffix in ('[jump target="*tail"', '[iscript]\n[jump *hidden]', '"""unfinished [jump *hidden]'):
            with self.subTest(suffix=suffix):
                report = self.report("*ok\n" + suffix)
                self.assertFalse(report["complete"])
                self.assertIn("syntax", [x["kind"] for x in report["issues"]])
                self.assertEqual([r["name"] for r in report["definitions"]], ["ok"])
                self.assertFalse(any(e["target"] == "*hidden" for e in report["edges"]))
        self.assertTrue(self.report("; comment only\n")["complete"])
        for wire in (b"\xff", b"\0", b"x" * (2 * 1024 * 1024 + 1)):
            for entry in (OUTLINE, SERVICE):
                refused = run(entry, wire)
                self.assertNotEqual(refused.returncode, 0)
                self.assertFalse(refused.stdout)

    def test_media_includes_real_gallery_paths_and_only_the_nested_theme_image_field(self):
        gallery = 'assets/bg/雨 夜.png'
        music = 'assets/bgm/出发.ogg'
        data = '{"schema":1,"title":"assets/bg/雨 夜.png","components":[{"id":"image","asset":"assets\\/bg/雨 夜.png"}]}'
        source = ('\ufeff; 站名 🚉\r\n[unlock type=cg id="' + gallery + '" name=ignored]' +
                  '[unlock type=music name="' + music + '"][unlock "' + gallery + '"]' +
                  '[unlock id=scene01][unlock type=cg id="' + music + '"][unlock id="$f.art"]\n'
                  '[ui_theme data=[=[' + data + ']=]]')
        report = self.report(source)
        self.assertEqual([(item["cmd"], item["path"], item["mode"]) for item in report["assets"]], [
            ('unlock', gallery, 'static'), ('unlock', music, 'static'), ('unlock', gallery, 'static'),
            ('unlock', '$f.art', 'dynamic'), ('ui_theme', gallery, 'static'),
        ])
        self.assertEqual(report["assets"][-1]["expected"], 'assets\\/bg/雨 夜.png')

    def test_cast_asset_ranges_target_only_the_path_and_preserve_escape_spelling(self):
        item = {"id": "4699d34d-fb34-4291-bd59-1610b25adde8", "kind": "fg", "path": "assets/fg/雨.png"}
        data = {"schema": 1, "roles": [], "assets": [item]}
        raw = json.dumps(data).replace("assets/fg", "assets\\/fg")
        text = "; @caesura-cast-v1 " + raw + "\n[ch text=\"assets/fg/雨.png\"]"
        ref, = self.report(text)["castAssets"]
        self.assertEqual(ref["id"], item["id"])
        expected = text.encode()[ref["start"]:ref["end"]].decode()
        self.assertEqual(ref["expected"], expected)
        self.assertEqual(json.loads('"' + expected + '"'), item["path"])
        self.assertNotIn("castAssets", self.report(text.replace("-v1", "-v2")))


    def test_previous_outline_index_and_debug_formats_remain_independent(self):
        wire = b"*begin\n[jump *begin]\n"
        outline = json.loads(run(OUTLINE, wire, None).stdout)
        self.assertEqual(outline["labels"], ["*begin"])
        self.assertEqual(json.loads(run(OUTLINE, wire, "--preview-signature").stdout), {"signature": None})
        self.assertEqual(json.loads(run(SERVICE, wire, "debug").stdout)["offsets"], [0, 7])
        self.assertEqual([item["kind"] for item in json.loads(run(SERVICE, wire, "index").stdout)],
                         ["definition", "reference"])

    def test_frozen_stress_and_deep_chain_each_match_in_both_processes(self):
        generated = stress.payload()
        self.assertEqual(hashlib.sha256(generated["stress.json"]).hexdigest(),
                         (FIXTURES / "stress.sha256").read_text(encoding="ascii").strip())
        cases = json.loads(generated["stress.json"])["cases"]
        for name, plan in cases.items():
            with self.subTest(case=name):
                chapters = {path[len(name) + 1:]: data for path, data in generated.items()
                            if path.startswith(name + "/") and path.endswith(".ks")}
                outgoing, cross, refs = {}, 0, 0
                for path, data in chapters.items():
                    report = self.report(data.decode("utf-8"))
                    self.assertTrue(report["complete"], report["issues"][:4])
                    outgoing[path, None] = []
                    for item in report["definitions"]:
                        outgoing[path, "*" + item["name"]] = []
                    for item in report["edges"]:
                        if item["mode"] == "file":
                            cross += 1
                            node = (item["path"], None)
                        else:
                            self.assertEqual(item["mode"], "label")
                            node = (path, item["target"])
                        outgoing[path, item["from"]].append(node)
                    refs += len(report["assets"])
                pending, visited = [(plan["entry"], None)], set()
                while pending:
                    node = pending.pop()
                    if node not in visited:
                        visited.add(node)
                        pending.extend(outgoing[node])
                self.assertEqual(len(visited), plan["scenes"])
                self.assertEqual(len(outgoing), plan["scenes"])
                self.assertEqual(sum(map(len, outgoing.values())), plan["edges"])
                self.assertEqual((cross, refs), (plan["cross_file"], plan["assets"]))


if __name__ == "__main__":
    unittest.main(verbosity=2)
