"""Exercise PowerShell runtime selection without installing or starting a server."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


@unittest.skipUnless(os.name == 'nt' and shutil.which('powershell.exe'), 'Windows PowerShell required')
class StartScriptTests(unittest.TestCase):
    def run_launcher(self, ready, explicit=False):
        # The launcher is real; only command discovery/interpreter processes
        # are replaced so tests do not depend on a developer's installed Pythons.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            scripts = root / 'scripts'
            scripts.mkdir()
            shutil.copyfile(ROOT / 'scripts/start.ps1', scripts / 'start.ps1')
            driver = root / 'driver.ps1'
            driver.write_text("""
$ErrorActionPreference = 'Stop'
function global:Get-Command {
  param([string]$Name, $CommandType, $ErrorAction)
  if ($Name -eq 'chosen-python') { return [pscustomobject]@{Source='MissingRuntime'} }
  if ($Name -eq 'python') { return [pscustomobject]@{Source='MissingRuntime'} }
  if ($Name -like '*codex-primary-runtime*python.exe') { return [pscustomobject]@{Source='ReadyRuntime'} }
}
function global:MissingRuntime {
  if ($args -contains '-c') {
    if (($args -join ' ') -like '*import pypdf*') { $global:LASTEXITCODE=1 }
    else { $global:LASTEXITCODE=0 }
  } else { Write-Output 'CHECK_MISSING_RUNTIME'; $global:LASTEXITCODE=1 }
}
function global:ReadyRuntime {
  if ($args -contains '-c') { $global:LASTEXITCODE=READY_EXIT }
  else { Write-Output 'CHECK_READY_RUNTIME'; $global:LASTEXITCODE=0 }
}
& (Join-Path $PSScriptRoot 'scripts/start.ps1') -Check EXPLICIT
exit $LASTEXITCODE
""".replace('READY_EXIT', '0' if ready else '1').replace('EXPLICIT', '-Python chosen-python' if explicit else ''), encoding='utf-8')
            return subprocess.run(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', str(driver)],
                                  capture_output=True, text=True, timeout=30)

    def test_skips_python_without_dependencies_and_check_uses_ready_runtime(self):
        result = self.run_launcher(ready=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('CHECK_READY_RUNTIME', result.stdout)
        self.assertNotIn('CHECK_MISSING_RUNTIME', result.stdout)

    def test_explicit_python_is_not_silently_replaced(self):
        result = self.run_launcher(ready=True, explicit=True)
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn('CHECK_MISSING_RUNTIME', result.stdout)
        self.assertNotIn('CHECK_READY_RUNTIME', result.stdout)

    def test_no_ready_runtime_checks_first_compatible_one(self):
        result = self.run_launcher(ready=False)
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn('CHECK_MISSING_RUNTIME', result.stdout)


if __name__ == '__main__': unittest.main()
