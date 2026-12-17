; "Open in Codev" shell verbs for folders, folder backgrounds, and drives.
; HKCU matches installer currentUser scope. %V = clicked path.
; NoWorkingDirectory keeps Explorer from overriding %V (System32 on Drive).

; Tauri includes this after utils.nsh. PREINSTALL is too late to repair
; PageReinstall: it could already have invoked the old uninstaller with _?=.
!macroundef SetContext
!macro SetContext
  !if "${INSTALLMODE}" != "currentUser"
    !error "Review Codev upgrade registration before changing install scope"
  !endif
  SetShellVarContext current
  ${If} ${RunningX64}
    !if "${ARCH}" == "x64"
      SetRegView 64
    !else if "${ARCH}" == "arm64"
      SetRegView 64
    !else
      SetRegView 32
    !endif
  ${EndIf}
  !if "${__FUNCTION__}" == ".onInit"
    ReadRegStr $0 HKCU "${UNINSTKEY}" "UninstallString"
    ${If} $0 != ""
      ReadRegStr $1 HKCU "${UNINSTKEY}" "InstallLocation"
      ; Tauri stores both values quoted. The uninstall key survives a publisher change.
      StrCpy $2 $1 -1 1
      ${If} $1 != '"$2"'
      ${OrIf} $2 == ""
      ${OrIf} $0 != '"$2\uninstall.exe"'
        Goto codev_invalid_path
      ${EndIf}
      ${IfNot} ${FileExists} "$2\${MAINBINARYNAME}.exe"
      ${AndIfNot} ${FileExists} "$2\uninstall.exe"
        codev_invalid_path:
        MessageBox MB_ICONSTOP "Invalid Codev installation path. Setup stopped without uninstalling." /SD IDOK
        SetErrorLevel 2
        Abort
      ${EndIf}
      StrCpy $INSTDIR $2
      ReadRegStr $3 HKCU "${MANUPRODUCTKEY}" ""
      ${If} $3 != $2
      ${OrIfNot} ${FileExists} "$2\${MAINBINARYNAME}.exe"
      ${OrIfNot} ${FileExists} "$2\uninstall.exe"
      ${OrIf} ${Silent}
        ; Old publisher or /S updater: show progress and skip uninstall.
        ${IfNot} ${Silent}
        ${AndIf} $PassiveMode != 1
          MessageBox MB_OKCANCEL "Update Codev in $2?" IDOK +2
          Abort
        ${EndIf}
        SetSilent normal
        StrCpy $UpdateMode 1
        StrCpy $PassiveMode 1
      ${EndIf}
    ${EndIf}
    ClearErrors
  !endif
!macroend

; Never kill by basename: the dev build may also be called codev.exe.
!macroundef CheckIfAppIsRunning
!macro CheckIfAppIsRunning executableName productName
  nsis_tauri_utils::FindProcessCurrentUser "${executableName}"
  Pop $R0
  ${If} $R0 = 0
    MessageBox MB_ICONSTOP "Exit ${productName} from the tray and close any other ${executableName} windows, then retry." /SD IDOK
    SetErrorLevel 2
    Abort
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
