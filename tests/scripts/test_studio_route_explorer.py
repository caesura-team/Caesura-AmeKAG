"""Exercise Studio's bounded route explorer through its production Lua process."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from caesura_build import find_lua

MAIN = "assets/script/main.ks"
EAST = "assets/script/east.ks"
WEST = "assets/script/west.ks"
EXPLORER = "scripts/studio_route_explorer.lua"
CHAPTERS = {
    MAIN: """; 车站 🚆
*start
[set var=f.tickets value=5]
[select]
[sel target="assets/script/east.ks::*beach" text="海风「抵达」" cond="f.tickets >= 1"]
[sel target="assets/script/west.ks::*city" text="路线 2"]
[sel target="assets/script/east.ks::*dock" text="路线 3"]
[sel target="assets/script/west.ks::*lake" text="路线 4"]
[sel target="assets/script/west.ks::*ridge" text="路线 5"]
[endselect]
[end]""",
    EAST: '*beach\n[ch text="海滩。🚆"][p][end]\n*dock\n[ch text="码头"][p][end]',
    WEST: '*city\n[ch text="城"][p][end]\n*lake\n[ch text="湖"][p][end]\n*ridge\n[ch text="峰"][p][end]',
}


def payload(sources, **options):
    header = dict(schema=1, mode="explore", entry=MAIN, seed=42, maxTokens=2000,
                  maxStates=500, maxDepth=32, timeMs=300000,
                  files=[dict(path=path, parts=1) for path in sources])
    header.update(options)
    lines = [json.dumps(line, ensure_ascii=False) for line in (header, *sources.values())]
    return ("\n".join(lines) + "\n").encode("utf8")


class RouteExplorer(unittest.TestCase):
    def invoke(self, data):
        return subprocess.run([find_lua(), "-E", EXPLORER], cwd=ROOT,
                              input=data, capture_output=True, timeout=12)

    def report(self, sources, **options):
        if isinstance(sources, str):
            sources = {MAIN: sources}
        result = self.invoke(payload(sources, **options))
        self.assertEqual(result.returncode, 0, result.stderr[:600])
        report = json.loads(result.stdout)
        self.assertEqual(report["schema"], 1)
        self.assertEqual(report["entry"], options.get("entry", MAIN))
        self.assertLessEqual(report["runs"], options.get("maxStates", 500))
        nodes = {n["id"]: n for n in report["nodes"]}
        for node in [*nodes.values(), *report["unvisited"]]:
            source = sources[node["path"]].encode("utf-8")
            self.assertLess(node["offset"], len(source), node)
            self.assertEqual(node["line"], 1 + source[:node["offset"]].count(b"\n"))
            source[:node["offset"]].decode("utf-8")
        edges = {(edge["from"], edge["to"]) for edge in report["edges"]}
        for row in report["results"]:
            self.assertTrue(all(n in nodes for n in row["steps"]))
            self.assertTrue(all(pair in edges for pair in zip(row["steps"], row["steps"][1:])))
            self.assertEqual(len(row["choices"]), len(row["decisions"]))
            self.assertLessEqual(len(row["steps"]), options.get("maxTokens", 2000))
            self.assertRegex(row["proof"], "^[a-f0-9]{16}$")
            self.assertRegex(row["state"], "^[a-f0-9]{16}$")
        return report

    def verify(self, script, row, **options):
        replay = self.report(script, mode="replay", decisions=row["decisions"], proof=row["proof"], **options)
        self.assertEqual(replay["status"], "verified", replay["results"])
        self.assertEqual(replay["runs"], 1)
        self.assertEqual(replay["results"][0]["proof"], row["proof"])
        return replay

    def test_dialogue_blocks_do_not_turn_literal_commands_into_branches(self):
        for ext in (".ks", ".Ksn"):
            with self.subTest(ext=ext):
                entry = "assets/script/start" + ext
                last, other = "assets/script/Last" + ext, "assets/script/Chapter" + ext
                source = ('*start\n*home  """\n海风 🌊\n[jump target="Chapter.ks"]\n"""\n'
                          f'[jump target="Last{ext}::*done"]')
                files = {entry: source, last: "*done\n[end]", other: '[assert exp="false"]'}
                result = self.report(files, entry=entry)
                self.assertEqual(result["status"], "complete")
                ending, = result["results"]
                self.assertEqual((ending["where"]["path"], ending["where"]["label"]), (last, "*done"))
                self.assertFalse(any(node["path"] == other for node in result["nodes"]))
                nodes = [node for node in result["nodes"] if node["path"] == entry]
                dialogue, = (node for node in nodes if node["cmd"] == "ch")
                jump, = (node for node in nodes if node["cmd"] == "jump")
                self.assertEqual(dialogue["offset"], source.encode().index(b'"""'))
                self.assertEqual(jump["offset"], source.encode().rindex(b'[jump'))
                self.assertEqual(jump["label"], "*home")
                self.verify(files, ending, entry=entry)

    def test_blank_dialogue_blocks_do_not_shift_the_next_instruction(self):
        source = '*start\n""""""\n"""\n  \t\n"""\n[ch text="风铃 🌙"]\n[end]\n"""  """'
        report = self.report(source)
        self.assertEqual(report["status"], "complete")
        self.assertEqual(report["results"][0]["status"], "ending")
        spoken = [node["offset"] for node in report["nodes"] if node["cmd"] == "ch"]
        self.assertEqual(spoken, [source.encode().index(b"[ch")])
        self.assertEqual(report["results"][0]["where"]["offset"], source.encode().index(b"[end]"))

    def test_incomplete_dialogue_block_cannot_claim_an_ending(self):
        result = self.report('*start\n"""未写完\n[end]')
        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["unparsed"], [{"path": MAIN, "reason": "syntax"}])
        self.assertFalse(any(node["cmd"] == "end" for node in result["nodes"]))
        ordinary = self.report('*start\n演示分隔符 """ 是三个引号。\n[end]')
        self.assertEqual(ordinary["status"], "complete")

    def test_three_chapters_five_qualified_endings_and_replays(self):
        report = self.report(CHAPTERS)
        self.assertEqual(report["status"], "complete")
        self.assertEqual(report["runs"], 6)
        self.assertEqual(len(report["results"]), 5)
        labels = ["beach", "city", "dock", "lake", "ridge"]
        for i, row in enumerate(report["results"], 1):
            self.assertEqual(row["status"], "ending")
            self.assertEqual(row["decisions"], [i])
            self.assertEqual(row["where"]["label"], "*" + labels[i-1])
            self.assertEqual(row["where"]["cmd"], "end")
            self.assertEqual(row["choices"][0]["visible"], 5)
            self.assertTrue(row["choices"][0]["target"].endswith("::*" + labels[i-1]))
            self.verify(CHAPTERS, row)
        taken = [edge["choice"] for edge in report["edges"] if edge.get("choice")]
        self.assertEqual(sorted(taken), [1, 2, 3, 4, 5])
        self.assertIn((MAIN, "end"), {(n["path"], n["cmd"]) for n in report["unvisited"]})
        self.assertNotIn((MAIN, "end"), {(n["path"], n["cmd"]) for n in report["nodes"]})

    def test_same_scene_condition_and_hidden_option_follow_the_runtime(self):
        ks = """[set var=f.can value=0]
[call target=*plus]
[if exp="f.can == 1"]
[button text="隐藏" target=*wrong cond="f.can == 3"]
[button text="可见" target=*ok x=tf.result cond="f.can > 0"]
[endbutton]
[endif]
*wrong
[assert exp="false"]
*ok
[assert exp="tf.result == '*ok'"][end]
*plus
[inc var=f.can][return]"""
        report = self.report(ks)
        self.assertEqual(report["status"], "complete", report["results"])
        row, = report["results"]
        self.assertEqual(row["where"]["label"], "*ok")
        self.assertEqual(row["choices"][0]["text"], "可见")
        self.assertEqual(row["choices"][0]["visible"], 1)
        self.assertIn("return", [n["cmd"] for n in report["nodes"]])
        self.verify(ks, row)

    def test_cross_scene_call_does_not_collapse_distinct_return_addresses(self):
        scripts = {MAIN: '[call target="east.ks::*same"][call target="east.ks::*same"][end]',
                   EAST: "*same\n[return]"}
        report = self.report(scripts)
        self.assertEqual(report["status"], "complete", report["results"])
        row, = report["results"]
        self.assertEqual(row["where"]["path"], MAIN)
        self.assertEqual(row["status"], "ending")
        callee = next(n["id"] for n in report["nodes"] if n["cmd"] == "return")
        self.assertEqual(row["steps"].count(callee), 2)

    def test_named_label_command_and_gallery_aliases_keep_the_actual_scene_identity(self):
        report = self.report('*start\n[jump target=*arrive]\n[assert exp="false"]\n'
                             '[label name=arrive][unlock name="assets/bg/港.png"]'
                             '[unlock type=music "assets/bgm/tide.wav"][end]')
        self.assertEqual(report["status"], "complete", report["results"])
        row, = report["results"]
        self.assertEqual(row["where"]["label"], "*arrive")
        self.assertEqual([node["label"] for node in report["nodes"] if node["cmd"] == "unlock"],
                         ["*arrive", "*arrive"])
        self.assertNotIn("assert", [node["cmd"] for node in report["nodes"]])

    def test_visual_cast_changes_are_markers_and_child_barriers_keep_the_child_location(self):
        source = {MAIN: '*start\n[call target="east.ks::*run"]\n[end]',
                  EAST: ('[label name=run]\n[ch name=Kai text=go]\n[sprite_swap speaker=Kai sprite="assets/fg/新.png"]'
                         '[sprite_move speaker=Kai x=100][sprite_scale speaker=Kai scale=1]'
                         '[sprite_fade speaker=Kai to=0]\n[return]')}
        report = self.report(source)
        self.assertEqual(report["status"], "complete", report["results"])
        self.assertEqual([node["cmd"] for node in report["nodes"] if node.get("presentation")],
                         ["sprite_swap", "sprite_move", "sprite_scale", "sprite_fade"])
        self.verify(source, report["results"][0])
        for tag, reason in (('[save slot=1]', 'storage'), ('[sprite_swap speaker=Kai sprite="$f.art"]', 'dynamic')):
            with self.subTest(tag=tag):
                source[EAST] = '[label name=run]\n[ch name=Kai text=go]\n' + tag + '\n[return]'
                blocked = self.report(source)
                row, = blocked["results"]
                self.assertEqual(row["reason"], reason)
                self.assertEqual((row["where"]["path"], row["where"]["label"], row["where"]["line"]),
                                 (EAST, "*run", 3))
                self.assertFalse(any(node["cmd"] in ("end", "return") for node in blocked["nodes"]))
                self.verify(source, row)

    def test_no_exit_and_a_counter_loop_are_different(self):
        closed = "*forever\n[jump target=*forever]\n[end]"
        row, = self.report(closed)["results"]
        self.assertEqual(row["status"], "loop")
        self.assertLess(len(row["steps"]), 10)
        self.verify(closed, row)
        finite = '[set var=f.i value=0][while exp="f.i < 3"][inc var=f.i][endwhile][assert exp="f.i == 3"][end]'
        report = self.report(finite)
        self.assertEqual(report["status"], "complete", report["results"])
        counter = next(n["id"] for n in report["nodes"] if n["cmd"] == "inc")
        self.assertEqual(report["results"][0]["steps"].count(counter), 3)

    def test_missing_variable_or_untrusted_expression_stops_before_fallthrough(self):
        for expr in ("f.unset", "os.time()", "math.random()", "f.ticket[1]", "f.x..'a'", "function() end"):
            with self.subTest(expr=expr):
                script = '[if exp="' + expr + '"][end][else][assert exp="false"][endif]'
                report = self.report(script)
                self.assertEqual(report["status"], "partial")
                row, = report["results"]
                self.assertEqual((row["status"], row["reason"]), ("unknown", "condition"))
                self.assertEqual(row["where"]["cmd"], "if")
                self.assertEqual(report["nodes"], [])

    def test_scripts_writes_malformed_saves_and_untrusted_calls_never_execute(self):
        with tempfile.TemporaryDirectory() as temp:
            marker = Path(temp) / "never.txt"
            body = f"io.open('{marker.as_posix()}','w'):write('bad'):close()"
            cases = [
                ("[iscript]\n" + body + "\n[endscript]", "lua"),
                ('[eval exp="' + body + '"]', "lua"),
                ('[button target=*ok cond="(function() ' + body + ' end)()"][endbutton]', "condition"),
                ('[ch text="$' + '{(function() ' + body + ' end)()}"]', "dynamic"),
                ("[autosave]", "storage"), ("[load slot=oops]", "storage"),
                ('[save slot=1]', "storage"), ('[openurl url="nonexistent"]', "external"),
                ('[unknown]', "unsupported"),
            ]
            for prefix, reason in cases:
                with self.subTest(prefix=prefix):
                    report = self.report(prefix + "\n*ok\n[end]")
                    row, = report["results"]
                    self.assertIn(row["status"], ("barrier", "unknown"))
                    self.assertEqual(row["reason"], reason)
                    self.assertFalse(marker.exists())
                    self.assertFalse(any(n["cmd"] == "end" for n in report["nodes"]))
                    self.verify(prefix + "\n*ok\n[end]", row)

    def test_seeded_replay_and_stale_or_impossible_choices(self):
        ks = '[random var=f.roll min=1 max=6][if exp="f.roll > 0"][end][endif]'
        row, = self.report(ks)["results"]
        self.assertEqual(row["random"], 42*48271 % 2147483647)
        self.verify(ks, row)
        for script, kwargs in ((ks, {"seed": 43}), (ks + "\n; source edit", {}), (ks, {"decisions": [1]})):
            replay = self.report(script, mode="replay", proof=row["proof"], **{"decisions": [], **kwargs})
            self.assertEqual(replay["status"], "diverged")

    def test_media_markers_are_explicit_and_real_audio_waits_are_barriers(self):
        ks = ('[bg storage="assets/bg/cloud.png"][csp name=Kai layer=h]'
              '[tween target=h attr=x to=45 dur=200][playvoice storage="x.wav" wait=false]'
              '[ch text="Hello" voice="x.wav"][p][end]')
        report = self.report(ks)
        self.assertEqual(report["status"], "complete", report["results"])
        self.assertEqual([node["cmd"] for node in report["nodes"] if node.get("presentation")],
                         ["bg", "csp", "tween", "playvoice", "ch"])
        self.verify(ks, report["results"][0])
        gated = self.report(ks.replace(' wait=false', ''))
        self.assertEqual(gated["results"][0]["reason"], "media")
        self.assertNotIn("end", {n["cmd"] for n in gated["nodes"]})

    def test_static_gallery_markers_are_reported_without_running_unlocks_or_skipping_barriers(self):
        tags = ('[unlock type=cg id="assets/bg/港.png"][unlock type=music id="assets/bgm/tide.wav"]'
                '[ending id=low_tide name="潮落"]')
        row, = self.report(tags + "[save slot=1][end]")["results"]
        self.assertEqual((row["status"], row["reason"]), ("barrier", "storage"))
        report = self.report(tags + "[end]")
        self.assertEqual(report["status"], "complete")
        self.assertEqual([n["cmd"] for n in report["nodes"] if n.get("presentation")],
                         ["unlock", "unlock", "ending"])
        self.verify(tags + "[end]", report["results"][0])
        for untrusted in ('[unlock type=steam id=123]', '[unlock type=cg id="&f.name"]',
                          '[ending id="%ending%"]', '[unlock id=abc cond="false"]', '[ending]'):
            result = self.report(untrusted + "[end]")
            self.assertNotIn("end", {n["cmd"] for n in result["nodes"]})
            self.assertIn(result["results"][0]["status"], ("barrier", "unknown"))

    def test_menu_cycles_are_local_and_do_not_swallow_an_exit(self):
        ks = '*again\n[select][sel target=*again text=Again][sel target=*done text=Done][endselect]\n*done\n[end]'
        report = self.report(ks)
        self.assertEqual(len(report["results"]), 2)
        self.assertEqual({row["status"] for row in report["results"]}, {"joined", "ending"})
        self.assertEqual(report["runs"], 3)

    def test_forced_menu_loop_is_not_a_successful_join(self):
        ks = '*again\n[select][sel target=*again text=Again][endselect]'
        report = self.report(ks)
        self.assertEqual(report["status"], "partial")
        row, = report["results"]
        self.assertEqual(row["status"], "loop")
        self.verify(ks, row)

    def test_terminal_state_contains_writes_by_the_last_dispatched_command(self):
        a = self.report('[set var=f.ticket value=10]')["results"][0]
        b = self.report('[set var=f.ticket value=11]')["results"][0]
        self.assertNotEqual(a["state"], b["state"])
        self.verify('[set var=f.ticket value=11]', b)

    def test_shortest_failed_path_and_unresolved_target_are_reproducible(self):
        script = """[select][sel target=*deep text=A][sel target=*bad text=B][sel target=*absent text=C][endselect]
*deep
[select][sel target=*bad text=D][endselect]
*bad
[assert exp="false" msg="fail"][end]"""
        report = self.report(script)
        shortest = report["results"][report["firstFailure"]-1]
        self.assertEqual(shortest["decisions"], [2])
        self.assertEqual(shortest["where"]["cmd"], "assert")
        self.assertEqual(shortest["status"], "failure")
        self.verify(script, shortest)
        missing = next(item for item in report["results"] if item["decisions"] == [3])
        self.assertEqual(missing["reason"], "destination")
        self.verify(script, missing)

    def test_bounds_never_claim_complete_coverage(self):
        for keyword, value in (("maxTokens", 3), ("maxStates", 2), ("maxDepth", 0)):
            with self.subTest(limit=keyword):
                report = self.report(CHAPTERS, **{keyword: value})
                self.assertEqual(report["status"], "partial")
                self.assertTrue(any(row["status"] == "budget" for row in report["results"]))
        large = "[wait ms=1]\n" * 5000 + "[end]"
        report = self.report(large, timeMs=1)
        self.assertEqual(report["status"], "partial")
        self.assertIn("time", [item["reason"] for item in report["results"]])

    def test_bad_protocol_is_rejected(self):
        for patch in ({"seed": 0}, {"maxTokens": 2001}, {"maxStates": 501},
                      {"mode": "eval"}, {"entry": "../project.ks"}, {"timeMs": -1},
                      {"mode": "replay", "decisions": [0]}, {"cwd": "unavailable"}):
            with self.subTest(patch=patch):
                reply = self.invoke(payload({MAIN: "[end]"}, **patch))
                self.assertNotEqual(reply.returncode, 0)
                self.assertEqual(reply.stdout, b"")


class RouteRandom(unittest.TestCase):
    def test_park_miller_rejection_sampling_and_limits(self):
        # Include an awkward interval which rejects almost half the samples.
        code = """
        package.path = 'scripts/?.lua'
        local draw = require('studio_route_random').integer
        for _,seed in ipairs{1, 100, 2147483646} do
            local state = seed
            for _,span in ipairs{1,2,1073741824,2147483646} do
                for i = 1, 32 do
                    local value, next_state = draw(state,-42,-43+span)
                    print(value,next_state)
                    state=next_state
                end
            end
        end
        for _,args in ipairs{{0,1,3},{2147483647,1,3},{2,0,2147483646},{2,5,4},{2,1.2,3}} do
            assert(not pcall(draw,table.unpack(args)))
        end
        """
        result = subprocess.run([find_lua(), "-E", "-e", code], cwd=ROOT,
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        expected = []
        for state in (1, 100, 2147483646):
            for span in (1, 2, 1073741824, 2147483646):
                for _ in range(32):
                    while True:
                        state = state * 48271 % 2147483647
                        value = state - 1
                        if value < 2147483646 - 2147483646 % span:
                            expected.append((value % span - 42, state))
                            break
        self.assertEqual([tuple(map(int, line.split())) for line in result.stdout.splitlines()], expected)


if __name__ == "__main__":
    unittest.main()
