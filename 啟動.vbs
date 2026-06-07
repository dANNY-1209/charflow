' CharFlow launcher - runs the app with NO visible console window.
' Double-click this instead of the .bat. The Electron window still appears as normal.
Option Explicit
Dim fso, shell, dir, logPath, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

dir = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = dir
logPath = dir & "\charflow.log"

' If deps are missing, install first (still hidden); then start the app.
' Output is redirected to charflow.log so problems can still be inspected.
cmd = "cmd /c (if not exist node_modules\electron npm install) && npm start > " & _
      Chr(34) & logPath & Chr(34) & " 2>&1"

' 0 = hidden window, False = don't wait for it to finish
shell.Run cmd, 0, False
