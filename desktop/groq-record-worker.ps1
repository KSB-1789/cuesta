param([string]$OutPath)
$ErrorActionPreference = "Stop"

$sig = @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class CuestaMci {
  [DllImport("winmm.dll", CharSet = CharSet.Unicode)]
  public static extern int mciSendString(string command, StringBuilder buffer, int bufferSize, IntPtr hwndCallback);
  [DllImport("winmm.dll", CharSet = CharSet.Unicode)]
  public static extern bool mciGetErrorString(int err, StringBuilder buffer, int bufferSize);

  public static string Send(string command) {
    int code = mciSendString(command, null, 0, IntPtr.Zero);
    if (code == 0) return null;
    StringBuilder sb = new StringBuilder(256);
    mciGetErrorString(code, sb, sb.Capacity);
    return "MCI " + code + ": " + sb.ToString();
  }
}
'@

function Emit-Line([string]$line) {
  [Console]::Out.WriteLine($line)
  [Console]::Out.Flush()
}

function Invoke-Mci([string]$command, [bool]$bestEffort = $false) {
  $err = [CuestaMci]::Send($command)
  if ($err -and -not $bestEffort) { throw $err }
}

$recording = $false

try {
  Add-Type -TypeDefinition $sig -ErrorAction SilentlyContinue | Out-Null
  Emit-Line "READY"

  while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $cmd = $line.Trim().ToUpperInvariant()
    if ($cmd -eq "QUIT") { break }

    if ($cmd -eq "START") {
      if (-not $recording) {
        Invoke-Mci "close cuesta" $true
        Invoke-Mci "open new type waveaudio alias cuesta"
        Invoke-Mci "set cuesta time format ms bitspersample 16 channels 1 samplespersec 16000 alignment 2 bytespersec 32000"
        Invoke-Mci "record cuesta"
        $recording = $true
      }
      Emit-Line "STATUS:listening"
      continue
    }

    if ($cmd -eq "STOP") {
      if (-not $recording) {
        Emit-Line "STATUS:off"
        continue
      }
      Invoke-Mci "stop cuesta"
      if (Test-Path -LiteralPath $OutPath) {
        Remove-Item -LiteralPath $OutPath -Force -ErrorAction SilentlyContinue
      }
      $safe = $OutPath.Replace('"', '')
      Invoke-Mci ('save cuesta "' + $safe + '"')
      Invoke-Mci "close cuesta" $true
      $recording = $false
      Emit-Line "SAVED"
      continue
    }
  }

  if ($recording) {
    try { [void][CuestaMci]::Send("stop cuesta") } catch {}
    try { [void][CuestaMci]::Send("close cuesta") } catch {}
  }
} catch {
  try { [void][CuestaMci]::Send("stop cuesta") } catch {}
  try { [void][CuestaMci]::Send("close cuesta") } catch {}
  $msg = $_.Exception.Message
  $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($msg))
  Emit-Line "ERR_B64:$b64"
  exit 1
}
