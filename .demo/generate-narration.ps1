Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SelectVoice('Microsoft Zira Desktop')
$s.Rate = 0
$items = @(
  @{ Path = 'C:/Users/bhang/ksb/learning/projects/cuesta/.demo/audio/cue-01.wav'; Text = 'Cuesta is a personal hands-free control layer for Windows.' },
  @{ Path = 'C:/Users/bhang/ksb/learning/projects/cuesta/.demo/audio/cue-02.wav'; Text = 'In Studio, train a switch from your own resting signal.' },
  @{ Path = 'C:/Users/bhang/ksb/learning/projects/cuesta/.demo/audio/cue-03.wav'; Text = 'Hold still for a three second baseline. Cuesta learns your neutral face.' },
  @{ Path = 'C:/Users/bhang/ksb/learning/projects/cuesta/.demo/audio/cue-04.wav'; Text = 'Now teach the movement. Capture one.' },
  @{ Path = 'C:/Users/bhang/ksb/learning/projects/cuesta/.demo/audio/cue-05.wav'; Text = 'Capture two.' },
  @{ Path = 'C:/Users/bhang/ksb/learning/projects/cuesta/.demo/audio/cue-06.wav'; Text = 'Capture three.' },
  @{ Path = 'C:/Users/bhang/ksb/learning/projects/cuesta/.demo/audio/cue-07.wav'; Text = 'Verify the gate, then arm and save the profile.' },
  @{ Path = 'C:/Users/bhang/ksb/learning/projects/cuesta/.demo/audio/cue-08.wav'; Text = 'One switch is armed and saved locally.' },
  @{ Path = 'C:/Users/bhang/ksb/learning/projects/cuesta/.demo/audio/cue-09.wav'; Text = 'Dictation is global. Control plus Windows starts it anywhere.' },
  @{ Path = 'C:/Users/bhang/ksb/learning/projects/cuesta/.demo/audio/cue-10.wav'; Text = 'In the browser preview, we can show the result in the scratchpad.' },
  @{ Path = 'C:/Users/bhang/ksb/learning/projects/cuesta/.demo/audio/cue-11.wav'; Text = 'Text lands in the focused field, or copies to the clipboard when nothing is focused.' },
  @{ Path = 'C:/Users/bhang/ksb/learning/projects/cuesta/.demo/audio/cue-12.wav'; Text = 'Settings exposes the live engine, model and Python status.' },
  @{ Path = 'C:/Users/bhang/ksb/learning/projects/cuesta/.demo/audio/cue-13.wav'; Text = 'If Whisper is unavailable, a deterministic formatter keeps text usable.' },
  @{ Path = 'C:/Users/bhang/ksb/learning/projects/cuesta/.demo/audio/cue-14.wav'; Text = 'Shift plus Windows drops into the floating HUD.' },
  @{ Path = 'C:/Users/bhang/ksb/learning/projects/cuesta/.demo/audio/cue-15.wav'; Text = 'Cuesta stays out of the way until a switch calls it.' }
)
foreach ($item in $items) {
  $s.SetOutputToWaveFile($item.Path)
  $s.Speak($item.Text)
}
$s.Dispose()
Write-Output 'narration generated'
