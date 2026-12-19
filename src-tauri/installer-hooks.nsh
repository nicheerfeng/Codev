; "Open in Codev" shell verbs for folders, folder backgrounds, and drives.
; HKCU matches installer currentUser scope. %V = clicked path.
; NoWorkingDirectory keeps Explorer from overriding %V (System32 on Drive).

!define CODEV_CLOSE_SCRIPT "${__FILEDIR__}\installer-close.ps1"

; Never kill by basename: the dev build may also be called codev.exe.
!macroundef CheckIfAppIsRunning
!macro CheckIfAppIsRunning executableName productName
  nsis_tauri_utils::FindProcessCurrentUser "${executableName}"
  Pop $R0
  ${If} $R0 = 0
    InitPluginsDir
    File "/oname=$PLUGINSDIR\installer-close.ps1" "${CODEV_CLOSE_SCRIPT}"
    ; The NSIS stub is 32-bit. Its redirected PowerShell cannot read x64 Process.Path.
    StrCpy $R2 "$SYSDIR"
    ${If} ${RunningX64}
      StrCpy $R2 "$WINDIR\Sysnative"
    ${EndIf}
    nsExec::ExecToStack '"$R2\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\installer-close.ps1" -TargetExe "$INSTDIR\${executableName}"'
    Pop $R0
    Pop $R1
    ${If} $R0 != "0"
      ${If} $R0 != "2"
        MessageBox MB_ICONSTOP "Could not close $INSTDIR\${executableName}. No files have been replaced." /SD IDOK
      ${EndIf}
      SetErrorLevel 2
      Abort
    ${EndIf}
  ${EndIf}
!macroend

; Do not block setup or uninstall on a slow Explorer shell extension.
!macroundef UPDATEFILEASSOC
!macro UPDATEFILEASSOC
  System::Call "shell32::SHChangeNotify(i,i,i,i) (${SHCNE_ASSOCCHANGED}, 0, 0, 0)"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Recreate the current verbs so Explorer drops a cached icon value.
  DeleteRegKey HKCU "Software\Classes\Directory\shell\OpenInCodev"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\OpenInCodev"
  DeleteRegKey HKCU "Software\Classes\Drive\shell\OpenInCodev"

  WriteRegStr HKCU "Software\Classes\Directory\shell\OpenInCodev" "" "Open in Codev"
  WriteRegStr HKCU "Software\Classes\Directory\shell\OpenInCodev" "Icon" '"$INSTDIR\codev.exe",0'
  WriteRegStr HKCU "Software\Classes\Directory\shell\OpenInCodev" "NoWorkingDirectory" ""
  WriteRegStr HKCU "Software\Classes\Directory\shell\OpenInCodev\command" "" '"$INSTDIR\codev.exe" "%V"'

  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\OpenInCodev" "" "Open in Codev"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\OpenInCodev" "Icon" '"$INSTDIR\codev.exe",0'
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\OpenInCodev" "NoWorkingDirectory" ""
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\OpenInCodev\command" "" '"$INSTDIR\codev.exe" "%V"'

  WriteRegStr HKCU "Software\Classes\Drive\shell\OpenInCodev" "" "Open in Codev"
  WriteRegStr HKCU "Software\Classes\Drive\shell\OpenInCodev" "Icon" '"$INSTDIR\codev.exe",0'
  WriteRegStr HKCU "Software\Classes\Drive\shell\OpenInCodev" "NoWorkingDirectory" ""
  WriteRegStr HKCU "Software\Classes\Drive\shell\OpenInCodev\command" "" '"$INSTDIR\codev.exe" "%V"'

  CreateDirectory "$LOCALAPPDATA\Codev"
  FileOpen $0 "$LOCALAPPDATA\Codev\install-stamp" w
  FileWrite $0 "${VERSION}"
  FileClose $0

  ; Refresh file associations and Explorer's icon cache immediately.
  !insertmacro UPDATEFILEASSOC

  ; Refresh only existing shortcuts so an opted-out shortcut is never created
  ; implicitly.
  IfFileExists "$DESKTOP\Codev.lnk" codev_refresh_desktop_icon codev_desktop_icon_done
codev_refresh_desktop_icon:
  Delete "$DESKTOP\Codev.lnk"
  CreateShortcut "$DESKTOP\Codev.lnk" "$INSTDIR\codev.exe" "" "$INSTDIR\codev.exe" 0
  !insertmacro SetLnkAppUserModelId "$DESKTOP\Codev.lnk"
codev_desktop_icon_done:
  IfFileExists "$SMPROGRAMS\Codev.lnk" codev_refresh_start_menu_icon codev_start_menu_icon_done
codev_refresh_start_menu_icon:
  Delete "$SMPROGRAMS\Codev.lnk"
  CreateShortcut "$SMPROGRAMS\Codev.lnk" "$INSTDIR\codev.exe" "" "$INSTDIR\codev.exe" 0
  !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\Codev.lnk"
codev_start_menu_icon_done:
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey HKCU "Software\Classes\Directory\shell\OpenInCodev"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\OpenInCodev"
  DeleteRegKey HKCU "Software\Classes\Drive\shell\OpenInCodev"
  !insertmacro UPDATEFILEASSOC
!macroend
