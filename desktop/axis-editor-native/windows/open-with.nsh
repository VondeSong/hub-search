; Add an Open With choice. The user owns the extension default and UserChoice.
!define AXIS_EDITOR_PROGID "AxisEditor.Markdown"
!define AXIS_EDITOR_CLASSES "Software\Classes"

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "${AXIS_EDITOR_CLASSES}\${AXIS_EDITOR_PROGID}" "" "Markdown document"
  WriteRegStr HKCU "${AXIS_EDITOR_CLASSES}\${AXIS_EDITOR_PROGID}" "FriendlyAppName" "Axis Editor"
  WriteRegStr HKCU "${AXIS_EDITOR_CLASSES}\${AXIS_EDITOR_PROGID}\Application" "ApplicationName" "Axis Editor"
  WriteRegStr HKCU "${AXIS_EDITOR_CLASSES}\${AXIS_EDITOR_PROGID}\DefaultIcon" "" '"$INSTDIR\axis-editor.exe",0'
  WriteRegStr HKCU "${AXIS_EDITOR_CLASSES}\${AXIS_EDITOR_PROGID}\shell\open\command" "" '"$INSTDIR\axis-editor.exe" "%1"'
  WriteRegNone HKCU "${AXIS_EDITOR_CLASSES}\.md\OpenWithProgids" "${AXIS_EDITOR_PROGID}"
  WriteRegNone HKCU "${AXIS_EDITOR_CLASSES}\.markdown\OpenWithProgids" "${AXIS_EDITOR_PROGID}"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegValue HKCU "${AXIS_EDITOR_CLASSES}\.md\OpenWithProgids" "${AXIS_EDITOR_PROGID}"
  DeleteRegValue HKCU "${AXIS_EDITOR_CLASSES}\.markdown\OpenWithProgids" "${AXIS_EDITOR_PROGID}"
  DeleteRegKey HKCU "${AXIS_EDITOR_CLASSES}\${AXIS_EDITOR_PROGID}"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
