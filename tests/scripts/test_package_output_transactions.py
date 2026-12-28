"""Real creator/Node CLI output transactions; only filesystem fault boundaries vary."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import caesura_build


def tree_bytes(root):
    if not root.exists():
        return None
    result = {}
    for path in sorted(root.rglob("*")):
        name = path.relative_to(root).as_posix()
        result[name] = "directory" if path.is_dir() else hashlib.sha256(path.read_bytes()).hexdigest()
    return result


class OutputTransactions:
    """Use a small project plus actual runtime/binary/profile, never a fake packager."""
    kind = None

    @classmethod
    def setUpClass(cls):
        cls.node = caesura_build.find_node()
        cls.lua = caesura_build.find_lua()
        cls.engine = caesura_build.find_engine() if cls.kind in ("native", "both") else None
        base = ROOT / "tmp"
        base.mkdir(exist_ok=True)
        cls.temp = tempfile.TemporaryDirectory(prefix="u21-output-transactions-", dir=base)
        cls.fixture = Path(cls.temp.name)
        if not cls.fixture.resolve().is_relative_to(base.resolve()):
            raise RuntimeError("fixture must remain under the owned test root")
        cls.tool = cls.fixture / "tool"
        cls.tool.mkdir()
        for directory in ("scripts", "config", "web"):
            shutil.copytree(ROOT / directory, cls.tool / directory,
                            ignore=shutil.ignore_patterns("node_modules", "__pycache__", "dist"))
        for name in ("LICENSE", "package.json", "package-lock.json", "npm-shrinkwrap.json"):
            if (ROOT / name).is_file():
                shutil.copy2(ROOT / name, cls.tool / name)
        if cls.kind in ("web", "both"):
            dist = ROOT / "web/dist"
            profile = json.loads((dist / "capabilities-build.json").read_text(encoding="utf-8"))
            for name in (*profile["bundle_files"], "capabilities-build.json"):
                target = cls.tool / "web/dist" / name
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(dist / name, target)
            if cls.kind == "both":
                # The real Python wrapper uses the normal Web CLI path, whose
                # tool-cache precondition precedes existing-dist reuse.
                cache = cls.tool / "cache/story/story.lua"
                cache.parent.mkdir(parents=True)
                shutil.copy2(ROOT / "cache/story/story.lua", cache)
        for name in ("fonts", "lang"):
            shutil.copytree(ROOT / "assets" / name, cls.tool / "assets" / name)
        if cls.kind in ("web", "both"):
            # The real player's HTML/manifest declare these icons. Keep the
            # transaction fixture's shared assets valid for offline packaging.
            for name in ("icon-192.png", "icon-512.png"):
                shutil.copy2(ROOT / "assets" / name, cls.tool / "assets" / name)
        cls.project = cls.tool / "项目 有空格"
        cls.project.mkdir()
        (cls.project / "caesura.project.json").write_text('{"capabilities":{}}\n', encoding="utf-8")
        (cls.project / "story.ks").write_text('[ch text="BASELINE_PACKAGE"]\n[end]\n', encoding="utf-8")
        cls.baseline = cls.tool / "基线 成品"
        cls.serial = 0
        cls.evidence = Path(os.environ["U21_TXN_EVIDENCE"]) if os.environ.get("U21_TXN_EVIDENCE") else None
        if cls.evidence:
            cls.evidence.mkdir(parents=True, exist_ok=True)
        result = cls.invoke(cls.baseline, label="baseline")
        if result.returncode:
            raise RuntimeError("Real CLI baseline failed:\n" + result.stdout + result.stderr)

    @classmethod
    def tearDownClass(cls):
        if not cls.fixture.resolve().is_relative_to((ROOT / "tmp").resolve()):
            raise RuntimeError("unsafe fixture cleanup")
        cls.temp.cleanup()

    @classmethod
    def paths(cls, parent):
        if cls.kind in ("native", "both"):
            tag = "win64" if os.name == "nt" else sys.platform
            return parent / (cls.project.name + "-game"), parent / (cls.project.name + "-" + tag + ".zip")
        return parent / "作品 成品", parent / "作品.zip"

    @classmethod
    def native_driver(cls, fault):
        driver = cls.fixture / ("native-" + fault + ".py")
        code = """import os, runpy, sys, zipfile
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import caesura_build
fault=os.environ.get('U21_TXN_FAULT')
copy=caesura_build.shutil.copy2
write=Path.write_text
archive_write=zipfile.ZipFile.write
rename=Path.rename
promotion_failed=False
def copy_boundary(source,destination,*args,**kwargs):
    result=copy(source,destination,*args,**kwargs)
    if Path(source).resolve()==Path(os.environ['CAESURA_ENGINE']).resolve() and fault=='parent-alias-retarget':
        caesura_build.subprocess.run([os.environ['CAESURA_NODE'],os.environ['U21_ALIAS_RETARGET_SCRIPT']],check=True)
    if Path(source).resolve()==Path(os.environ['CAESURA_ENGINE']).resolve() and fault=='concurrent-note':
        Path(os.environ['U21_PUBLIC_DIRECTORY'],'notes-during-build.txt').write_bytes(b'user edit while packaging')
        print('U21_REAL_CONCURRENT_NOTE',flush=True)
    if Path(source).resolve()==Path(os.environ['CAESURA_ENGINE']).resolve() and fault in ('copy','interrupt'):
        print('U21_REAL_COPY_BOUNDARY',flush=True)
        if fault=='interrupt':
            Path(os.environ['U21_TXN_BARRIER']).write_bytes(b'copied')
            while True: __import__('time').sleep(0.1)
        raise OSError('U21_INJECTED_COPY_FAILURE')
    return result
def write_boundary(path,*args,**kwargs):
    result=write(path,*args,**kwargs)
    if path.name=='HOW-TO-PLAY.txt' and fault=='completion':
        print('U21_REAL_COMPLETION_BOUNDARY',flush=True)
        raise OSError('U21_INJECTED_COMPLETION_FAILURE')
    return result
def zip_boundary(self,*args,**kwargs):
    result=archive_write(self,*args,**kwargs)
    if fault=='zip':
        print('U21_REAL_ZIP_BOUNDARY',flush=True)
        raise OSError('U21_INJECTED_ZIP_FAILURE')
    return result
def rename_boundary(path,destination,*args,**kwargs):
    global promotion_failed
    if fault in ('input-between-targets','asset-between-targets') and not promotion_failed and Path(destination).name==Path(os.environ['U21_SOURCE_STORY']).parent.name+'-game':
        result=rename(path,destination,*args,**kwargs)
        promotion_failed=True
        if fault=='input-between-targets':
            Path(os.environ['U21_SOURCE_STORY']).write_text('[ch text="CHANGED_DURING_BOTH"]\\n[end]\\n',encoding='utf-8')
            print('U21_REAL_INPUT_CHANGED_BETWEEN_TARGETS',flush=True)
        else:
            asset=Path(os.environ['U21_CHANGE_INPUT'])
            if os.environ['U21_CHANGE_OPERATION']=='delete': asset.unlink()
            else: asset.write_bytes(b'CHANGED_ASSET_DURING_BOTH')
            print('U21_REAL_ASSET_CHANGED_BETWEEN_TARGETS',flush=True)
        return result
    if fault=='promotion' and not promotion_failed and Path(destination)==Path(os.environ['U21_PUBLIC_DIRECTORY']):
        promotion_failed=True
        print('U21_REAL_PROMOTION_BOUNDARY',flush=True)
        raise OSError('U21_INJECTED_PROMOTION_FAILURE')
    return rename(path,destination,*args,**kwargs)
caesura_build.shutil.copy2=copy_boundary
Path.write_text=write_boundary
zipfile.ZipFile.write=zip_boundary
Path.rename=rename_boundary
script=str(Path(sys.argv[1])/'caesura.py')
sys.argv=[script]+sys.argv[2:]
runpy.run_path(script,run_name='__main__')
"""
        driver.write_text(code, encoding="utf-8")
        return driver

    @classmethod
    def node_loader(cls, fault):
        loader = cls.fixture / ("node-" + fault + ".mjs")
        loader.write_text("""import fs from 'node:fs';
import child from 'node:child_process';
import {basename,resolve,join} from 'node:path';
import {syncBuiltinESMExports} from 'node:module';
const fault=process.env.U21_TXN_FAULT;
const copy=fs.copyFileSync,write=fs.writeFileSync,spawn=child.spawnSync;
const rename=fs.renameSync;
let promotionFailed=false;
fs.copyFileSync=function(source,destination,...args){
  const result=copy(source,destination,...args);
  if(String(destination).replaceAll('\\\\','/').endsWith('/cache/story/story.lua') && fault==='parent-alias-retarget'){
    const moved=spawn(process.execPath,[process.env.U21_ALIAS_RETARGET_SCRIPT],{stdio:'inherit'});
    if(moved.status!==0) throw new Error('owned parent alias retarget failed');
  }
  if(String(destination).replaceAll('\\\\','/').endsWith('/cache/story/story.lua') && fault==='concurrent-note'){
    write(join(process.env.U21_PUBLIC_DIRECTORY,'notes-during-build.txt'),'user edit while packaging');
    console.log('U21_REAL_CONCURRENT_NOTE');
  }
  if(String(destination).replaceAll('\\\\','/').endsWith('/cache/story/story.lua') && ['copy','interrupt'].includes(fault)){
    console.log('U21_REAL_COPY_BOUNDARY');
    if(fault==='interrupt'){
      write(process.env.U21_TXN_BARRIER,'copied');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);
    }
    throw new Error('U21_INJECTED_COPY_FAILURE');
  }
  return result;
};
fs.renameSync=function(source,destination,...args){
  if(fault==='promotion' && !promotionFailed && resolve(destination)===resolve(process.env.U21_PUBLIC_DIRECTORY)){
    promotionFailed=true;
    console.log('U21_REAL_PROMOTION_BOUNDARY');
    throw new Error('U21_INJECTED_PROMOTION_FAILURE');
  }
  return rename(source,destination,...args);
};
fs.writeFileSync=function(path,...args){
  const result=write(path,...args);
  if(basename(String(path))==='MANIFEST.txt' && fault==='completion'){
    console.log('U21_REAL_COMPLETION_BOUNDARY');
    throw new Error('U21_INJECTED_COMPLETION_FAILURE');
  }
  return result;
};
child.spawnSync=function(command,args,options){
  if(fault==='zip' && args?.[0]==='-c' && String(args[1]).includes('zipfile.ZipFile')){
    const prefix="import zipfile\\n_old_write=zipfile.ZipFile.write\\ndef _fail_write(self,*a,**k):\\n r=_old_write(self,*a,**k)\\n print('U21_REAL_ZIP_BOUNDARY',flush=True)\\n raise OSError('U21_INJECTED_ZIP_FAILURE')\\nzipfile.ZipFile.write=_fail_write\\n";
    args=[args[0],prefix+args[1],...args.slice(2)];
  }
  return spawn(command,args,options);
};
syncBuiltinESMExports();
""", encoding="utf-8")
        return loader

    @classmethod
    def command(cls, parent, fault=None, barrier=None):
        env = dict(os.environ, CAESURA_LUA=str(cls.lua), CAESURA_NODE=str(cls.node))
        env.pop("NODE_OPTIONS", None)
        if cls.engine:
            env["CAESURA_ENGINE"] = str(cls.engine)
        if fault:
            env["U21_TXN_FAULT"] = fault
            env["U21_PUBLIC_DIRECTORY"] = str(cls.paths(parent)[0])
        if barrier:
            env["U21_TXN_BARRIER"] = str(barrier)
        if cls.kind == "native":
            args = ["package", str(cls.project), "--target", "windows", "--out", str(parent), "--engine", str(cls.engine)]
            command = [sys.executable, str(cls.tool / "scripts/caesura.py"), *args]
            if fault:
                command = [sys.executable, str(cls.native_driver(fault)), str(cls.tool / "scripts"), *args]
        else:
            directory, archive = cls.paths(parent)
            command = [str(cls.node), str(cls.tool / "scripts/package_game.mjs"), "--no-web-build",
                       "--out", str(directory), "--zip", str(archive), str(cls.project)]
            if fault:
                env["NODE_OPTIONS"] = "--import=" + cls.node_loader(fault).as_uri()
        return command, env

    @classmethod
    def save_log(cls, label, command, result):
        if not cls.evidence:
            return
        stem = cls.kind + "-" + label
        (cls.evidence / (stem + ".stdout.log")).write_text(result.stdout, encoding="utf-8")
        (cls.evidence / (stem + ".stderr.log")).write_text(result.stderr, encoding="utf-8")
        (cls.evidence / (stem + ".json")).write_text(json.dumps({
            "command": command, "cwd": str(cls.tool), "exit_code": result.returncode,
        }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    @classmethod
    def invoke(cls, parent, fault=None, label=None):
        command, env = cls.command(parent, fault)
        result = subprocess.run(command, cwd=cls.tool, env=env, capture_output=True,
                                text=True, encoding="utf-8", errors="replace", timeout=180)
        cls.save_log(label or fault or "run", command, result)
        return result

    def setUp(self):
        type(self).serial += 1
        self.case = self.tool / ("独占 case " + str(type(self).serial))
        self.case.mkdir()
        self.output = self.case / "交付 输出"
        shutil.copytree(self.baseline, self.output)
        self.directory, self.archive = self.paths(self.output)
        (self.project / "story.ks").write_text('[ch text="REPLACEMENT_PACKAGE"]\n[end]\n', encoding="utf-8")
        self.maxDiff = 1200

    def check_preserved(self, before, result):
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn("COMPLETE", result.stdout)
        self.assertEqual(tree_bytes(self.output), before, "existing delivery/user bytes changed")

    def test_untouched_owned_output_can_be_rebuilt(self):
        result = self.invoke(self.output, label=self._testMethodName)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PACKAGE COMPLETE", result.stdout)
        self.assertTrue(self.archive.is_file())
        target = self.directory / ("projects" if self.kind == "native" else "demo") / self.project.name / "story.ks"
        self.assertIn("REPLACEMENT_PACKAGE", target.read_text(encoding="utf-8"))

    def directory_alias(self, alias, target):
        self.assertTrue(alias.parent.resolve().is_relative_to(self.fixture.resolve()))
        self.assertTrue(target.resolve().is_relative_to(self.fixture.resolve()))
        command = [str(self.node), "-e",
                   "require('node:fs').symlinkSync(process.argv[1],process.argv[2],process.platform==='win32'?'junction':'dir')",
                   str(target), str(alias)]
        result = subprocess.run(command, cwd=self.tool, capture_output=True, text=True,
                                encoding="utf-8", errors="replace", timeout=30)
        self.save_log(self._testMethodName + "-create-alias", command, result)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(alias.resolve(), target.resolve())
        self.addCleanup(self.remove_directory_alias, alias)

    def remove_directory_alias(self, alias):
        if not os.path.lexists(alias):
            return
        self.assertTrue(alias.parent.resolve().is_relative_to(self.fixture.resolve()))
        self.assertTrue(alias.resolve().is_relative_to(self.fixture.resolve()))
        self.assertTrue(alias.is_symlink() or getattr(alias.lstat(), "st_file_attributes", 0) & 0x400)
        if os.name == "nt": alias.rmdir()
        else: alias.unlink()

    def test_parent_directory_alias_publishes_only_the_named_physical_outputs(self):
        physical = self.case / "physical parent"
        physical.mkdir()
        sentinel = physical / "unrelated.txt"
        sentinel.write_bytes(b"unrelated physical parent contents")
        alias = self.case / "parent alias"
        self.directory_alias(alias, physical)
        for existing in (False, True):
            with self.subTest(existing=existing):
                parent = alias / ("new nested/output" if not existing else "existing output")
                actual_parent = physical / parent.relative_to(alias)
                if existing:
                    shutil.copytree(self.baseline, actual_parent)
                result = self.invoke(parent, label=self._testMethodName + "-" + str(existing))
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertIn("PACKAGE COMPLETE", result.stdout)
                directory, archive = self.paths(actual_parent)
                self.assertTrue(archive.is_file())
                self.assertTrue((directory / ".caesura-output.json").is_file())
                target = directory / ("projects" if self.kind == "native" else "demo") / self.project.name / "story.ks"
                self.assertIn("REPLACEMENT_PACKAGE", target.read_text(encoding="utf-8"))
                self.assertEqual(alias.resolve(), physical.resolve())
                self.assertEqual(sentinel.read_bytes(), b"unrelated physical parent contents")
                self.assertEqual(set(path.name for path in actual_parent.iterdir()),
                                 {directory.name, archive.name, "." + archive.name + ".caesura.json"})

    def test_parent_alias_retarget_during_copy_cannot_redirect_publication(self):
        physical, redirected = self.case / "physical parent", self.case / "redirected parent"
        for path in (physical, redirected):
            path.mkdir()
            (path / "unrelated.txt").write_bytes(b"unrelated parent bytes")
        redirected_before = tree_bytes(redirected)
        alias = self.case / "parent alias"
        self.directory_alias(alias, physical)
        script = self.case / "retarget-owned-alias.mjs"
        script.write_text("""import fs from 'node:fs';
import {resolve,relative,dirname,isAbsolute} from 'node:path';
const [alias,target,owned]=['U21_ALIAS_PATH','U21_ALIAS_TARGET','U21_ALIAS_OWNER'].map(name=>process.env[name]);
for(const path of [resolve(alias),fs.realpathSync(dirname(alias)),fs.realpathSync(target)]) {
  const r=relative(fs.realpathSync(owned),path);
  if(!r || r.startsWith('..') || isAbsolute(r)) throw new Error('alias operation escapes the owned fixture');
}
if(!fs.lstatSync(alias).isSymbolicLink()) throw new Error('expected an owned directory alias');
fs.unlinkSync(alias);
fs.symlinkSync(target,alias,process.platform==='win32'?'junction':'dir');
console.log('U21_REAL_PARENT_ALIAS_RETARGET');
""", encoding="utf-8")
        command, env = self.command(alias / "named output", "parent-alias-retarget")
        env.update(U21_ALIAS_PATH=str(alias), U21_ALIAS_TARGET=str(redirected),
                   U21_ALIAS_OWNER=str(self.fixture), U21_ALIAS_RETARGET_SCRIPT=str(script))
        result = subprocess.run(command, cwd=self.tool, env=env, capture_output=True, text=True,
                                encoding="utf-8", errors="replace", timeout=180)
        self.save_log(self._testMethodName, command, result)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(result.stdout.count("U21_REAL_PARENT_ALIAS_RETARGET"), 1)
        directory, archive = self.paths(physical / "named output")
        self.assertTrue((directory / ".caesura-output.json").is_file())
        self.assertTrue(archive.is_file())
        self.assertEqual(alias.resolve(), redirected.resolve())
        self.assertEqual(tree_bytes(redirected), redirected_before)
        self.assertEqual((physical / "unrelated.txt").read_bytes(), b"unrelated parent bytes")

    def test_output_leaf_and_internal_directory_links_are_preserved_and_refused(self):
        linked_target = self.case / "linked target"
        linked_target.mkdir()
        (linked_target / "user.txt").write_bytes(b"linked user content")
        target_before = tree_bytes(linked_target)
        for internal in (False, True):
            with self.subTest(internal=internal):
                parent = self.case / ("internal-link output" if internal else "leaf-link output")
                parent.mkdir()
                directory, archive = self.paths(parent)
                if internal:
                    shutil.copytree(self.baseline, parent, dirs_exist_ok=True)
                link = directory / "linked child" if internal else directory
                self.directory_alias(link, linked_target)
                before = tree_bytes(parent)
                result = self.invoke(parent, label=self._testMethodName + "-" + str(internal))
                self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertNotIn("COMPLETE", result.stdout)
                self.assertIn("linked output", (result.stdout + result.stderr).lower())
                self.assertEqual(tree_bytes(parent), before)
                self.assertEqual(tree_bytes(linked_target), target_before)
                self.assertEqual(link.resolve(), linked_target.resolve())

    def test_added_notes_are_preserved_and_replacement_is_refused(self):
        (self.directory / "notes.txt").write_text("user notes must survive", encoding="utf-8")
        before = tree_bytes(self.output)
        self.check_preserved(before, self.invoke(self.output, label=self._testMethodName))

    def test_new_save_is_preserved_and_replacement_is_refused(self):
        save = self.directory / "saves/user-slot.bin"
        save.parent.mkdir(exist_ok=True)
        save.write_bytes(b"user save after playing")
        before = tree_bytes(self.output)
        self.check_preserved(before, self.invoke(self.output, label=self._testMethodName))

    def test_modified_generated_file_is_preserved(self):
        runtime = self.directory / "scripts/backend.lua"
        runtime.write_bytes(runtime.read_bytes() + b"\n-- USER MODIFICATION\n")
        before = tree_bytes(self.output)
        self.check_preserved(before, self.invoke(self.output, label=self._testMethodName))

    def test_same_size_generated_edit_is_preserved(self):
        runtime = self.directory / "scripts/backend.lua"
        original = runtime.read_bytes()
        runtime.write_bytes(bytes([original[0] ^ 1]) + original[1:])
        self.assertEqual(runtime.stat().st_size, len(original))
        before = tree_bytes(self.output)
        self.check_preserved(before, self.invoke(self.output, label=self._testMethodName))

    def test_legacy_marker_without_content_ownership_is_preserved(self):
        # A former version's marker cannot distinguish same-size user edits.
        (self.directory / ".caesura-output.json").unlink(missing_ok=True)
        before = tree_bytes(self.output)
        self.check_preserved(before, self.invoke(self.output, label=self._testMethodName))

    def test_modified_archive_is_preserved(self):
        self.archive.write_bytes(self.archive.read_bytes() + b"USER ARCHIVE CHANGE")
        before = tree_bytes(self.output)
        self.check_preserved(before, self.invoke(self.output, label=self._testMethodName))

    def test_copy_failure_keeps_the_previous_delivery(self):
        before = tree_bytes(self.output)
        result = self.invoke(self.output, "copy", self._testMethodName)
        self.assertIn("U21_REAL_COPY_BOUNDARY", result.stdout)
        self.check_preserved(before, result)

    def test_completion_write_failure_keeps_the_previous_delivery(self):
        before = tree_bytes(self.output)
        result = self.invoke(self.output, "completion", self._testMethodName)
        self.assertIn("U21_REAL_COMPLETION_BOUNDARY", result.stdout)
        self.check_preserved(before, result)

    def test_zip_failure_keeps_old_zip_and_reports_no_success(self):
        before = tree_bytes(self.output)
        result = self.invoke(self.output, "zip", self._testMethodName)
        self.assertIn("U21_REAL_ZIP_BOUNDARY", result.stdout)
        self.check_preserved(before, result)

    def test_promotion_failure_restores_directory_zip_and_receipt(self):
        before = tree_bytes(self.output)
        result = self.invoke(self.output, "promotion", self._testMethodName)
        self.assertIn("U21_REAL_PROMOTION_BOUNDARY", result.stdout)
        self.check_preserved(before, result)

    def test_notes_added_during_packaging_are_preserved(self):
        before = tree_bytes(self.output)
        name = self.directory.relative_to(self.output).as_posix() + "/notes-during-build.txt"
        before[name] = hashlib.sha256(b"user edit while packaging").hexdigest()
        result = self.invoke(self.output, "concurrent-note", self._testMethodName)
        self.assertIn("U21_REAL_CONCURRENT_NOTE", result.stdout)
        self.check_preserved(before, result)

    def test_interruption_after_a_real_copy_keeps_previous_delivery(self):
        before = tree_bytes(self.output)
        barrier = self.case / "copy-barrier"
        command, env = self.command(self.output, "interrupt", barrier)
        process = subprocess.Popen(command, cwd=self.tool, env=env, stdout=subprocess.PIPE,
                                   stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace",
                                   creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        try:
            deadline = time.monotonic() + 30
            while not barrier.exists() and process.poll() is None and time.monotonic() < deadline:
                time.sleep(0.02)
            reached = barrier.exists()
            if process.poll() is None:
                process.kill()  # Exact owned process; barrier has no active compiler/child.
            stdout, stderr = process.communicate(timeout=10)
        finally:
            if process.poll() is None:
                process.kill(); process.wait(timeout=10)
        result = subprocess.CompletedProcess(command, process.returncode, stdout, stderr)
        self.save_log(self._testMethodName, command, result)
        self.assertTrue(reached, stdout + stderr)
        self.check_preserved(before, result)


class TestNativeOutputTransactions(OutputTransactions, unittest.TestCase):
    kind = "native"

    def test_build_accepts_parent_alias_without_following_the_output_leaf(self):
        physical = self.case / "physical builds"
        physical.mkdir()
        (physical / "sentinel.txt").write_bytes(b"preserve build parent")
        alias = self.case / "build parent alias"
        self.directory_alias(alias, physical)
        command = [sys.executable, str(self.tool / "scripts/caesura.py"), "build", str(self.project),
                   "--engine", str(self.engine), "--out", str(alias / "named build")]
        _, env = self.command(self.output)
        result = subprocess.run(command, cwd=self.tool, env=env, capture_output=True, text=True,
                                encoding="utf-8", errors="replace", timeout=180)
        self.save_log(self._testMethodName, command, result)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        actual = physical / "named build"
        self.assertTrue((actual / "BUILD-INFO.json").is_file())
        before = tree_bytes(actual)
        self.directory_alias(alias / "linked build", actual)
        command[-1] = str(alias / "linked build")
        result = subprocess.run(command, cwd=self.tool, env=env, capture_output=True, text=True,
                                encoding="utf-8", errors="replace", timeout=180)
        self.save_log(self._testMethodName + "-leaf", command, result)
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("linked output", result.stderr.lower())
        self.assertNotIn("COMPLETE", result.stdout)
        self.assertEqual(tree_bytes(actual), before)
        self.assertEqual((physical / "sentinel.txt").read_bytes(), b"preserve build parent")

    def test_both_rejects_web_destination_escape_before_native_publication(self):
        for existing in (False, True):
            with self.subTest(existing=existing):
                outside = self.fixture / ("outside-tool-delivery-" + str(existing))
                if existing:
                    shutil.copytree(self.baseline, outside)
                before = tree_bytes(outside)
                command, env = self.command(outside)
                command[command.index("windows")] = "both"
                result = subprocess.run(command, cwd=self.tool, env=env, capture_output=True,
                                        text=True, encoding="utf-8", errors="replace", timeout=180)
                self.save_log(self._testMethodName + "-" + str(existing), command, result)
                self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertIn("Web output must stay inside", result.stderr)
                self.assertNotIn("COMPLETE", result.stdout)
                self.assertEqual(tree_bytes(outside), before)


class TestWebOutputTransactions(OutputTransactions, unittest.TestCase):
    kind = "web"

    def test_parent_alias_cannot_escape_the_web_output_root(self):
        physical = self.fixture / "outside tool root"
        physical.mkdir()
        (physical / "sentinel.txt").write_bytes(b"outside root must stay unchanged")
        before = tree_bytes(physical)
        alias = self.case / "outside parent alias"
        self.directory_alias(alias, physical)
        result = self.invoke(alias / "named output", label=self._testMethodName)
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn("COMPLETE", result.stdout)
        self.assertEqual(tree_bytes(physical), before)
        self.assertEqual(alias.resolve(), physical.resolve())

    def test_prototype_named_user_file_is_preserved(self):
        (self.directory / "__proto__").write_bytes(b"user file with a JavaScript property name")
        before = tree_bytes(self.output)
        self.check_preserved(before, self.invoke(self.output, label=self._testMethodName))


class TestOfflineWebPackaging(unittest.TestCase):
    """Run the actual creator CLI from a read-only tool tree with an empty PATH."""

    @classmethod
    def setUpClass(cls):
        cls.dist = Path(os.environ.get("CAESURA_TEST_WEB_DIST", ROOT / "web/dist")).resolve()
        cls.node = Path(caesura_build.find_node()).resolve()
        cls.lua = Path(caesura_build.find_lua()).resolve()

    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="caesura-offline-web-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.tool = self.root / "只读 工具"
        self.project = self.root / "作者 作品"
        self.deliver = self.root / "选择的 交付目录"
        self.extra = self.root / "另一个 目录"
        self.empty_path = self.root / "empty-path"
        for directory in (self.tool, self.project, self.deliver, self.extra, self.empty_path):
            directory.mkdir()

        # Reproduce the install's exact compiled-player input manifest.
        # The optional prebuilt path may belong to another clean checkout.
        profile = json.loads((self.dist / "capabilities-build.json").read_text(encoding="utf-8"))
        for relative in profile["source_files"]:
            target = self.tool / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(self.dist.parent.parent / relative, target)
        for name in ("caesura.py", "caesura_build.py", "studio_game_identity.py", "cubism_assets.py",
                     "player_payload.json", "package_game.mjs"):
            shutil.copy2(ROOT / "scripts" / name, self.tool / "scripts" / name)
        shutil.copytree(self.dist, self.tool / "web/dist")
        for directory in ("fonts", "lang"):
            shutil.copytree(ROOT / "assets" / directory, self.tool / "assets" / directory)
        for name in ("icon-192.png", "icon-512.png"):
            shutil.copy2(ROOT / "assets" / name, self.tool / "assets" / name)
        self.author_asset = "assets/bg/subdir/author.png"
        for root, payload in ((self.tool, b"shared asset"), (self.project, b"author asset")):
            asset = root / self.author_asset
            asset.parent.mkdir(parents=True)
            asset.write_bytes(payload)
        lua = self.tool / "external/lua" / self.lua.name
        lua.parent.mkdir(parents=True)
        shutil.copy2(self.lua, lua)
        (self.project / "caesura.project.json").write_text('{"capabilities":{}}\n', encoding="utf-8")
        (self.project / "story.ks").write_text('[ch text="AUTHOR_OFFLINE_STORY"]\n[end]\n', encoding="utf-8")
        self.env = {**os.environ, "PATH": str(self.empty_path), "CAESURA_NODE": str(self.node)}
        self.env.pop("CAESURA_LUA", None)
        self.env.pop("NODE_OPTIONS", None)
        # POSIX permissions enforce read-only installation for normal writers.
        # Snapshot the entire tree on all hosts, including Windows where chmod
        # on a directory alone cannot enforce a read-only directory policy.
        if os.name != "nt":
            def restore_write():
                for path in [self.tool, *self.tool.rglob("*")]:
                    path.chmod(path.stat().st_mode | 0o200)
            self.addCleanup(restore_write)
            for path in [*self.tool.rglob("*"), self.tool]:
                path.chmod(path.stat().st_mode & ~0o222)
            if os.geteuid() != 0:
                self.assertFalse(os.access(self.tool, os.W_OK))
        self.before = tree_bytes(self.tool)

    def run_cli(self, *args, env=None):
        return subprocess.run([sys.executable, str(self.tool / "scripts/caesura.py"), "package",
                               str(self.project), "--target", "web", *args],
                              cwd=self.project, env=self.env if env is None else env,
                              capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=180)

    def test_offline_export_keeps_tool_readonly_and_creates_verified_zip(self):
        result = self.run_cli("--offline", "--output-root", str(self.deliver))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PACKAGE COMPLETE", result.stdout)
        directory = self.deliver / (self.project.name + "-web")
        archive = directory.with_suffix(".zip")
        story = directory / "cache/story/story.lua"
        self.assertIn(b"AUTHOR_OFFLINE_STORY", story.read_bytes())
        self.assertEqual((directory / self.author_asset).read_bytes(), b"author asset")
        self.assertEqual(tree_bytes(self.tool), self.before)
        import zipfile
        with zipfile.ZipFile(archive) as output:
            self.assertIsNone(output.testzip())
            self.assertEqual(output.read("cache/story/story.lua"), story.read_bytes())
            self.assertEqual(output.read(self.author_asset), b"author asset")
        rebuild = self.run_cli("--offline", "--output-root", str(self.deliver))
        self.assertEqual(rebuild.returncode, 0, rebuild.stdout + rebuild.stderr)
        self.assertEqual(tree_bytes(self.tool), self.before)
        self.assertFalse(list(self.deliver.glob("*.staging-*")))
        self.assertFalse(list(self.deliver.glob("*.previous-*")))

    def test_offline_rejects_unselected_outputs_and_invalid_node(self):
        sentinel = self.extra / "existing.txt"
        sentinel.write_bytes(b"must stay")
        external_zip = self.extra / "escape.zip"
        before_external = tree_bytes(self.extra)
        escaped = self.run_cli("--offline", "--output-root", str(self.deliver), "--out", str(self.extra))
        self.assertNotEqual(escaped.returncode, 0, escaped.stdout + escaped.stderr)
        self.assertIn("output root", escaped.stderr.lower())
        zipped = subprocess.run(
            [str(self.node), str(self.tool / "scripts/package_game.mjs"), str(self.project),
             "--offline", "--output-root", str(self.deliver), "--out", str(self.deliver / "game"),
             "--zip", str(external_zip), "--python", sys.executable],
            cwd=self.project, env=self.env, capture_output=True, text=True, encoding="utf-8",
            errors="replace", timeout=180,
        )
        self.assertNotEqual(zipped.returncode, 0, zipped.stdout + zipped.stderr)
        self.assertIn("--zip", zipped.stderr)
        invalid_node = self.run_cli("--offline", "--output-root", str(self.deliver),
                                    env={**self.env, "CAESURA_NODE": "an-invalid-node"})
        self.assertNotEqual(invalid_node.returncode, 0, invalid_node.stdout + invalid_node.stderr)
        self.assertIn("CAESURA_NODE", invalid_node.stderr)
        self.assertEqual(tree_bytes(self.extra), before_external)
        self.assertEqual(tree_bytes(self.tool), self.before)
        self.assertEqual(list(self.deliver.iterdir()), [])


class TestCombinedOutputTransactions(unittest.TestCase):
    """One real --target both command owns the complete delivery transaction."""
    kind = "both"
    setUpClass = classmethod(OutputTransactions.setUpClass.__func__)
    tearDownClass = classmethod(OutputTransactions.tearDownClass.__func__)
    paths = classmethod(OutputTransactions.paths.__func__)
    native_driver = classmethod(OutputTransactions.native_driver.__func__)
    node_loader = classmethod(OutputTransactions.node_loader.__func__)
    save_log = classmethod(OutputTransactions.save_log.__func__)
    invoke = classmethod(OutputTransactions.invoke.__func__)
    setUp = OutputTransactions.setUp
    check_preserved = OutputTransactions.check_preserved

    def test_offline_combined_transaction_publishes_to_authorized_root(self):
        selected = self.fixture / "作者选择的 输出目录"
        selected.mkdir()
        command, env = self.command(selected)
        command.extend(["--offline", "--output-root", str(selected)])
        env["PATH"] = str(self.fixture / "no-system-tools")
        result = subprocess.run(command, cwd=self.tool, env=env, capture_output=True,
                                text=True, encoding="utf-8", errors="replace", timeout=180)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PACKAGE COMPLETE (2 artifacts)", result.stdout)
        native, native_zip = self.paths(selected)
        web = selected / (self.project.name + "-web")
        web_zip = web.with_suffix(".zip")
        self.assertTrue((native / "BUILD-INFO.json").is_file())
        self.assertIn(b"REPLACEMENT_PACKAGE", (web / "cache/story/story.lua").read_bytes())
        self.assertTrue(native_zip.is_file())
        self.assertTrue(web_zip.is_file())
        self.assertEqual(len(list(selected.iterdir())), 6)

    @classmethod
    def command(cls, parent, fault=None, barrier=None):
        env = dict(os.environ, CAESURA_LUA=str(cls.lua), CAESURA_NODE=str(cls.node),
                   CAESURA_ENGINE=str(cls.engine))
        env.pop("NODE_OPTIONS", None)
        args = ["package", str(cls.project), "--target", "both", "--out", str(parent),
                "--engine", str(cls.engine)]
        command = [sys.executable, str(cls.tool / "scripts/caesura.py"), *args]
        if fault:
            env["U21_TXN_FAULT"] = fault
            env["U21_PUBLIC_DIRECTORY"] = str(parent / (cls.project.name + "-web"))
            env["U21_SOURCE_STORY"] = str(cls.project / "story.ks")
            if fault.startswith("asset-"):
                _, scope, operation = fault.split("-")
                env["U21_TXN_FAULT"] = "asset-between-targets"
                env["U21_CHANGE_OPERATION"] = operation
                source = cls.project if scope == "project" else cls.tool
                env["U21_CHANGE_INPUT"] = str(source / "assets/资源.bin")
            env["NODE_OPTIONS"] = "--import=" + cls.node_loader(fault).as_uri()
            if fault in ("promotion", "input-between-targets") or fault.startswith("asset-"):
                # Old code promotes Web in Node; unified commit promotes in the
                # real Python parent. Inject the same final-path rename in both.
                command = [sys.executable, str(cls.native_driver(fault)), str(cls.tool / "scripts"), *args]
        return command, env

    def test_success_publishes_both_targets_with_one_completion(self):
        (self.output / "out-root-notes.txt").write_bytes(b"unrelated output-root content")
        result = self.invoke(self.output, label=self._testMethodName)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(result.stdout.count("PACKAGE COMPLETE"), 1, result.stdout)
        for target, scene_root in (("game", "projects"), ("web", "demo")):
            directory = self.output / (self.project.name + "-" + target)
            scene = directory / scene_root / self.project.name / "story.ks"
            self.assertIn("REPLACEMENT_PACKAGE", scene.read_text(encoding="utf-8"))
            self.assertTrue((directory / ".caesura-output.json").is_file())
        self.assertEqual(len(list(self.output.glob("*.zip"))), 2)
        self.assertEqual((self.output / "out-root-notes.txt").read_bytes(), b"unrelated output-root content")

    def test_second_target_copy_failure_preserves_every_previous_output(self):
        before = tree_bytes(self.output)
        result = self.invoke(self.output, "copy", self._testMethodName)
        self.assertIn("U21_REAL_COPY_BOUNDARY", result.stdout)
        self.check_preserved(before, result)

    def test_second_target_completion_failure_preserves_every_previous_output(self):
        before = tree_bytes(self.output)
        result = self.invoke(self.output, "completion", self._testMethodName)
        self.assertIn("U21_REAL_COMPLETION_BOUNDARY", result.stdout)
        self.check_preserved(before, result)

    def test_second_target_zip_failure_preserves_every_previous_output(self):
        before = tree_bytes(self.output)
        result = self.invoke(self.output, "zip", self._testMethodName)
        self.assertIn("U21_REAL_ZIP_BOUNDARY", result.stdout)
        self.check_preserved(before, result)

    def test_final_promotion_failure_restores_every_previous_output(self):
        before = tree_bytes(self.output)
        result = self.invoke(self.output, "promotion", self._testMethodName)
        self.assertIn("U21_REAL_PROMOTION_BOUNDARY", result.stdout)
        self.check_preserved(before, result)

    def test_inputs_changed_between_targets_cannot_publish_mixed_versions(self):
        before = tree_bytes(self.output)
        result = self.invoke(self.output, "input-between-targets", self._testMethodName)
        self.assertIn("U21_REAL_INPUT_CHANGED_BETWEEN_TARGETS", result.stdout)
        self.check_preserved(before, result)

    def test_second_target_failure_never_publishes_a_new_native_delivery(self):
        fresh = self.case / "全新 成品"
        self.assertFalse(fresh.exists())
        result = self.invoke(fresh, "zip", self._testMethodName)
        self.assertIn("U21_REAL_ZIP_BOUNDARY", result.stdout)
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn("COMPLETE", result.stdout)
        self.assertFalse(fresh.exists(), "failed both command exposed a new first-target delivery")

    def check_asset_changes_between_targets(self, scope):
        source = self.project if scope == "project" else self.tool
        asset = source / "assets/资源.bin"
        asset.parent.mkdir(exist_ok=True)
        for operation in ("modify", "add", "delete"):
            with self.subTest(operation=operation):
                if operation == "add":
                    asset.unlink(missing_ok=True)
                else:
                    asset.write_bytes(b"asset selected before either target was prepared")
                output = self.case / (scope + "-" + operation)
                shutil.copytree(self.baseline, output)
                before = tree_bytes(output)
                result = self.invoke(output, "asset-" + scope + "-" + operation,
                                     self._testMethodName + "-" + operation)
                self.assertIn("U21_REAL_ASSET_CHANGED_BETWEEN_TARGETS", result.stdout)
                self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertNotIn("COMPLETE", result.stdout)
                self.assertEqual(tree_bytes(output), before)

    def test_project_asset_changes_between_targets_preserve_all_outputs(self):
        self.check_asset_changes_between_targets("project")

    def test_shared_asset_changes_between_targets_preserve_all_outputs(self):
        # Not referenced by the Native scene: Web still ships the shared pool.
        self.check_asset_changes_between_targets("shared")


if __name__ == "__main__":
    unittest.main(verbosity=2)
