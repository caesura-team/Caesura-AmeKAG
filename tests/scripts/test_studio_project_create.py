"""Run the isolated Studio create CLI. All output and faults stay in a fresh directory."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
CLI = ROOT / "scripts/caesura.py"
TEMPLATES = ROOT / "tools/project_templates"
STORY = '\ufeff*start\r\n[ch name="小雨" text="下一班车 🎵"]\r\n[p]\r\n[end]\r\n'


def tree(root):
    return {p.relative_to(root).as_posix(): p.read_bytes() if p.is_file() else None
            for p in root.rglob("*")}


def folder_id(folder):
    status = folder.stat()
    dev = status.st_dev & 0xffffffff if os.name == "nt" else status.st_dev
    ino = status.st_ino & 0xffffffffffffffff if os.name == "nt" else status.st_ino
    return hashlib.sha256(f"{dev}:{ino}".encode("ascii")).hexdigest()


def redirect(link, target):
    if os.name == "nt":
        import _winapi
        _winapi.CreateJunction(str(target), str(link))
    else:
        link.symlink_to(target, target_is_directory=True)


class CreateTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="studio-create-")
        self.addCleanup(temporary.cleanup)
        self.work = Path(temporary.name).resolve()
        self.parent = self.work / "创作目录 🎵"
        self.parent.mkdir()
        (self.parent / "保留.txt").write_bytes(b"sentinel")

    def install(self):
        tools = self.work / "install"
        (tools / "scripts").mkdir(parents=True)
        for file in ("caesura.py", "caesura_build.py", "studio_export.py", "studio_game_identity.py",
                     "player_payload.json", "cubism_assets.py"):
            shutil.copyfile(CLI.parent / file, tools / "scripts" / file)
        shutil.copytree(TEMPLATES, tools / "tools/project_templates")
        return tools

    def create(self, name="回声月台", template="basic", request=None, *, code=None, out=None,
               cli=CLI, fault=None, separator=True, parent_id=None):
        target = self.parent / name if out is None else out
        payload = request if request is not None else {"schema": 1}
        wire = payload if isinstance(payload, bytes) else json.dumps(payload, ensure_ascii=False).encode()
        command = [sys.executable, "-I", "-B", "-X", "utf8"]
        if fault:
            command += ["-c", FAULT, fault]
        command += [str(cli), "create"]
        if not separator:
            command.append(name)
        command += ["--template", template, "--out", str(target), "--studio-json"]
        if parent_id is not None:
            command += ["--expected-parent", parent_id]
        if separator:
            command += ["--", name]
        result = subprocess.run(command, cwd=self.work, input=wire, capture_output=True, timeout=15)
        self.assertTrue(result.stdout, result.stderr.decode("utf-8", errors="replace"))
        response = json.loads(result.stdout.splitlines()[-1])
        if code:
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(set(response), {"ok", "code", "message"})
            self.assertIs(response["ok"], False)
            self.assertEqual(response["code"], code, response)
            self.assertRegex(response["message"], "[一-龥]")
            self.assertNotIn(str(self.work), response["message"])
            self.assertNotIn("Traceback", result.stderr.decode("utf-8", errors="replace"))
        else:
            self.assertEqual(result.returncode, 0, response)
            self.assertEqual(response, {"ok": True, **({"folderId": folder_id(target)} if parent_id else {})})
        self.assertEqual((self.parent / "保留.txt").read_bytes(), b"sentinel")
        return target

    def test_checks_parent_before_staging_and_reports_the_published_directory(self):
        self.create(parent_id=folder_id(self.work), code="LOCATION_CHANGED")
        self.assertEqual(tree(self.parent), {"保留.txt": b"sentinel"})
        original = self.create(parent_id=folder_id(self.parent))
        target = self.parent / "副本"
        for source_id in (folder_id(self.work), folder_id(original)):
            result = subprocess.run([sys.executable, "-I", "-B", "-X", "utf8", CLI, "duplicate", original,
                                     "--out", target, "--expected-parent", folder_id(self.parent),
                                     "--expected-source", source_id], capture_output=True, timeout=15)
            if source_id != folder_id(original):
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(target.exists())
            else:
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout), {"ok": True, "folderId": folder_id(target)})
                self.assertEqual(tree(target), tree(original))

    def test_preserves_template_content_name_and_entry(self):
        for template in ("basic", "blank", "showcase"):
            with self.subTest(template=template):
                name = "-雪夜 " + template
                target = self.create(name, template)
                expected = tree(TEMPLATES / template)
                actual = tree(target)
                manifest = json.loads(actual.pop("caesura.project.json"))
                expected.pop("caesura.project.json")
                self.assertEqual(actual, expected)
                self.assertEqual((manifest["name"], manifest["template"], manifest["entry"]),
                                 (name, template, "story.Ksn"))
                self.assertEqual(manifest["created"], manifest["modified"])
                self.assertTrue(manifest["created"])
                self.assertRegex(manifest["gameId"], r"^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$")

    def test_new_games_have_distinct_identities_even_with_the_same_template(self):
        ids = {json.loads((self.create(name) / "caesura.project.json").read_bytes())["gameId"]
               for name in ["同一片海", "同一片海 2"]}
        self.assertEqual(len(ids), 2)

    def test_custom_basic_script_is_written_byte_for_byte(self):
        before = tree(TEMPLATES / "basic")
        target = self.create("新" * 40, request={"schema": 1, "story": STORY}, separator=False)
        self.assertEqual((target / "story.Ksn").read_bytes(), STORY.encode())
        self.assertEqual((target / "assets/bg/station.png").read_bytes(), before["assets/bg/station.png"])
        self.assertEqual(before, tree(TEMPLATES / "basic"))
        self.assertEqual(sorted(p.name for p in self.parent.iterdir()), ["保留.txt", "新" * 40])

    def test_invalid_names_and_relative_or_mismatched_locations(self):
        before = tree(self.parent)
        for name in ("", ".", "..", " a", "a ", "bad.", "a:b", "a|b", "bad?", "a/b", "a\\b", "a\x7f",
                     "aux", "NUL.ks", "conin$", "Com1.txt", "lpt²", "新" * 41):
            with self.subTest(name=name):
                self.create(name, code="INVALID_PROJECT_NAME")
        self.create("other", out=self.parent / "actual", code="INVALID_PROJECT_NAME")
        self.create("relative", out="relative", code="INVALID_PROJECT_NAME")
        self.assertEqual(tree(self.parent), before)
        self.assertFalse((self.work / "relative").exists())

    def test_malformed_request_and_unsupported_template_leave_no_output(self):
        for payload in (b"", b"\xff", b"{", b'{"schema":1,"schema":1}', [], {}, {"schema": True},
                        {"schema": 2}, {"schema": 1, "unexpected": "data"}):
            with self.subTest(payload=payload):
                self.create(request=payload, code="INVALID_STORY")
        for story in (None, "", "  \n", "\ufeff\r\n", " \ufeff ", "text\0end", [], {},
                      "x" * (2 * 1024 * 1024 + 1)):
            with self.subTest(story_type=type(story).__name__):
                self.create(request={"schema": 1, "story": story}, code="INVALID_STORY")
        self.create(template="blank", request={"schema": 1, "story": STORY}, code="INVALID_STORY")
        self.create(template="live2d", code="INVALID_TEMPLATE")
        self.create(template="../outside", code="INVALID_TEMPLATE")
        self.assertEqual(tree(self.parent), {"保留.txt": b"sentinel"})

    def test_existing_directory_file_and_competing_creator_are_preserved(self):
        for name in ("empty", "existing"):
            (self.parent / name).mkdir()
        (self.parent / "existing/original.ks").write_bytes(b"original")
        before = tree(self.parent)
        for name in ("empty", "existing", "保留.txt"):
            self.create(name, code="PROJECT_EXISTS")
        self.assertEqual(tree(self.parent), before)
        for name in ("race-empty", "race-full"):
            target = self.create(name, code="PROJECT_EXISTS", fault=name)
            self.assertTrue(target.is_dir())
            self.assertEqual(tree(target), {} if name == "race-empty" else {"foreign.ks": b"foreign"})
        self.assertFalse(list(self.parent.glob(".caesura-*")))

    def test_linked_destination_and_template_do_not_modify_foreign_data(self):
        external = self.work / "external"
        external.mkdir()
        (external / "note").write_bytes(b"outside")
        redirect(self.parent / "alias", external)
        self.create("alias", code="PROJECT_EXISTS")
        self.create("game", out=self.parent / "alias/game", code="CREATE_FAILED")
        tools = self.install()
        redirect(tools / "tools/project_templates/basic/assets/linked", external)
        self.create(cli=tools / "scripts/caesura.py", code="INVALID_TEMPLATE")
        self.assertEqual(tree(external), {"note": b"outside"})
        self.assertFalse((self.parent / "回声月台").exists())

    def test_names_planted_in_the_staging_folder_cannot_overwrite_external_files(self):
        external = self.work / "external"
        (external / "bg").mkdir(parents=True)
        (external / "bg/README.md").write_bytes(b"keep original")
        (external / "original.lua").write_bytes(b"private")
        before = tree(external)
        for fault in ("stage-link", "hard-link"):
            with self.subTest(fault=fault):
                self.create(code="CREATE_FAILED", fault=fault)
                self.assertEqual(tree(external), before)
                self.assertEqual(tree(self.parent), {"保留.txt": b"sentinel"})

    def test_damaged_inputs_do_not_fall_back_to_launch_directory(self):
        tools = self.install()
        source = tools / "tools/project_templates/basic"
        shutil.copytree(TEMPLATES, self.work / "tools/project_templates")
        for name, data in (("story.Ksn", None), ("entry.lua", b""), ("caesura.project.json", b"[]"),
                           ("caesura.project.json", b'{"template":"basic"}'),
                           ("caesura.project.json", b'{"template":"basic","name":"a","entry":"other.ks"}')):
            with self.subTest(name=name):
                item = source / name
                original = item.read_bytes()
                if data is None:
                    item.unlink()
                else:
                    item.write_bytes(data)
                try:
                    self.create(cli=tools / "scripts/caesura.py", code="INVALID_TEMPLATE")
                finally:
                    item.write_bytes(original)
        self.assertEqual(tree(self.parent), {"保留.txt": b"sentinel"})

    def test_copy_or_metadata_failure_never_publishes_partial_project(self):
        for fault in ("copy", "write", "unsupported"):
            with self.subTest(fault=fault):
                self.create(request={"schema": 1, "story": STORY}, fault=fault, code="CREATE_FAILED")
                self.assertEqual(tree(self.parent), {"保留.txt": b"sentinel"})

    def test_legacy_create_still_accepts_cli_only_templates_and_display_name(self):
        result = subprocess.run([sys.executable, "-I", "-B", str(CLI), "create", "legacy",
                                 "--template", "kag3", "--name", "旧工程", "--description", "说明"],
                                cwd=self.work, capture_output=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)
        manifest = json.loads((self.work / "legacy/caesura.project.json").read_bytes())
        self.assertEqual((manifest["name"], manifest["description"]), ("旧工程", "说明"))
        self.assertIn("gameId", manifest)
        self.assertNotIn("entry", manifest)


FAULT = """
import runpy,sys
from pathlib import Path
fault = sys.argv[1]
sys.argv = sys.argv[2:]
sys.path.insert(0, str(Path(sys.argv[0]).parent))
import studio_export
if fault.startswith("race"):
    publish = studio_export._publish_project
    def compete(stage, destination):
        destination.mkdir()
        if fault == 'race-full':
            (destination / 'foreign.ks').write_bytes(b'foreign')
        publish(stage, destination)
    studio_export._publish_project = compete
elif fault == 'unsupported':
    import types
    studio_export.sys = types.SimpleNamespace(platform="unsupported")
    studio_export.os = types.SimpleNamespace(**{**vars(studio_export.os), "name": "posix"})
elif fault in ('stage-link', 'hard-link'):
    import os
    reserve = studio_export._reserve_output_directory
    def plant(parent, prefix):
        stage = reserve(parent, prefix)
        external = Path.cwd() / 'external'
        if fault == 'hard-link':
            os.link(external / 'original.lua', stage / 'entry.lua')
        elif os.name == 'nt':
            import _winapi
            _winapi.CreateJunction(str(external), str(stage / 'assets'))
        else:
            (stage / 'assets').symlink_to(external, target_is_directory=True)
        return stage
    studio_export._reserve_output_directory = plant
else:
    def fail(event, args):
        if event == 'open' and fault == 'copy' and args[1] == 'x' and Path(args[0]).name == 'story.Ksn':
            raise OSError('injected exclusive copy fault')
        if event == 'open' and fault == 'write' and args[1] == 'x' and Path(args[0]).name == '.new-caesura.project.json':
            raise OSError('injected metadata fault')
    sys.addaudithook(fail)
runpy.run_path(sys.argv[0], run_name="__main__")
"""


if __name__ == "__main__":
    unittest.main()
