import hashlib, json, os, sys
from datetime import datetime, timezone
from pathlib import Path
root = Path.cwd().resolve()
sys.path.insert(0, str(root / 'scripts'))
from package_runtime import run_runtime_command
output = root / 'build-macos-install-reports' / 'apple-tool-diagnostics'
output.mkdir(parents=True, exist_ok=False)
report = {'schema': 1, 'status': 'DIAGNOSTIC_ONLY', 'commands': [],
          'started_utc': datetime.now(timezone.utc).isoformat(),
          'scope': 'Raw version-option results and tool identities; unsupported options are retained, never package acceptance.'}
environment = {'PATH': '/usr/bin:/bin:/usr/sbin:/sbin', 'HOME': str(Path.home()),
               'TMPDIR': os.environ.get('RUNNER_TEMP', '/tmp'), 'LANG': 'C', 'LC_ALL': 'C'}
def identity(path):
    resolved = path.resolve(strict=True)
    with resolved.open('rb') as stream:
        sha = hashlib.file_digest(stream, 'sha256').hexdigest()
    return {'path': str(resolved), 'sha256': sha, 'size': resolved.stat().st_size}
for name, option in (('install_name_tool', '-version'), ('codesign', '--version'), ('xcodebuild', '-version')):
    executable = Path('/usr/bin') / name
    item = {'argv': [str(executable), option], 'status': 'NOT_RUN'}
    report['commands'].append(item)
    control = output / (name + '.owned')
    try:
        item['image_before'] = identity(executable)
        with (output / (name + '.stdout')).open('xb') as stdout, (output / (name + '.stderr')).open('xb') as stderr:
            item['runtime'] = run_runtime_command(item['argv'], root, environment, control, stdout, stderr, 20)
        item['status'] = 'RESULT_RECORDED'
    except Exception as error:
        item['status'] = 'UNAVAILABLE_OR_FAILED'
        item['error'] = f'{type(error).__name__}: {error}'
        if (control / 'run.json').is_file():
            item['runtime'] = json.loads((control / 'run.json').read_text(encoding='utf-8'))
    finally:
        try:
            item['image_after'] = identity(executable)
        except Exception as error:
            item['image_after_error'] = f'{type(error).__name__}: {error}'
        (output / 'report.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
report['finished_utc'] = datetime.now(timezone.utc).isoformat()
(output / 'report.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
print(json.dumps({'status': 'DIAGNOSTIC_ONLY', 'report': str(output / 'report.json')}))
