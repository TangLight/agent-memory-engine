' Silent background launcher for AIMemoryAutoSync Windows Scheduled Task
' Prevents console window flashing every N minutes while preserving interactive user credentials & Toast notifications.
If WScript.Arguments.Count >= 2 Then
  Dim shell, cmd
  Set shell = CreateObject("WScript.Shell")
  cmd = """" & WScript.Arguments(0) & """ """ & WScript.Arguments(1) & """ now --auto"
  shell.Run cmd, 0, True
End If
