; Walder's additions to electron-builder's NSIS installer (`nsis.include` in
; electron-builder.yml).
;
; Launch at login (2026-11-13). `app.setLoginItemSettings` writes an HKCU Run
; value (QA row 8.5) and electron-builder's uninstaller never removes it, so
; uninstalling with the item ticked left a startup entry pointing at a deleted
; exe, and a later reinstall into the same folder started at login unasked.
; The value is named after the app's AppUserModelID: `com.victorprehn.walder`
; since the packaged Windows build sets it (src/main/index.ts, `appId` in
; electron-builder.yml), `electron.app.Walder` before that. Both are removed:
; Windows QA 2026-12-15 found the old name alone left the new one behind.
; The ${isUpdated} guard is essential: installing a new version runs the old
; uninstaller with --updated, and deleting the value there would switch Launch
; at login off on every update.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.victorprehn.walder"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.Walder"
  ${endIf}
!macroend
