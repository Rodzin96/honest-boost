; installer.nsh — Honest Boost
; Problema corrigido: se o app estiver aberto como administrador, o
; instalador (sem elevação) não conseguia fechá-lo e travava no erro
; "Não foi possível fechar o Honest Boost" com loop de Repetir.
;
; Estratégia em camadas:
;   1. customInit: encerra o app logo no início (taskkill /F).
;   2. customCheckAppRunning (substitui a checagem padrão do
;      electron-builder): tenta encerrar de novo e aguarda o processo
;      sumir; se ele resistir (ex.: rodando elevado) e o instalador não
;      estiver elevado, relança o próprio instalador como administrador
;      (UAC) uma única vez — elevado, o taskkill funciona.
;   3. Se ainda assim não fechar, mensagem clara em pt-BR e Abort,
;      sem loop de Repetir.
;   4. customUnInstall: mesmo encerramento na desinstalação.

!include "LogicLib.nsh"
!include "FileFunc.nsh"
!insertmacro GetParameters
!insertmacro GetOptions

; Retorna em $0: 1 se "Honest Boost.exe" está rodando, 0 se não.
!macro HBAppRunning
  nsExec::ExecToStack 'cmd /c tasklist /FI "IMAGENAME eq Honest Boost.exe" /NH 2>nul | find /I "Honest Boost.exe" >nul'
  Pop $0
  ${If} $0 == 0
    StrCpy $0 1
  ${Else}
    StrCpy $0 0
  ${EndIf}
!macroend

; Encerra o app e aguarda até ~5s o processo sumir. $0 = 1 se ainda roda.
!macro HBKillApp
  nsExec::Exec 'taskkill /F /IM "Honest Boost.exe" /T'
  Pop $1
  StrCpy $2 0
  ${Do}
    !insertmacro HBAppRunning
    ${If} $0 == 0
      ${ExitDo}
    ${EndIf}
    Sleep 500
    IntOp $2 $2 + 1
  ${LoopWhile} $2 < 10
!macroend

!macro customInit
  !insertmacro HBKillApp
!macroend

!macro customCheckAppRunning
  !insertmacro HBKillApp
  ${If} $0 == 1
    ; Processo resistiu — quase sempre é o app rodando como administrador
    ; e o instalador sem elevação. Relança elevado uma única vez.
    ${GetParameters} $3
    ${GetOptions} $3 "/HB_ELEVATED" $4
    ${If} ${Errors}
      ClearErrors
      DetailPrint "Honest Boost está aberto como administrador. Solicitando elevação para fechar o app e continuar..."
      ExecShell "runas" "$EXEPATH" "$3 /HB_ELEVATED"
      ${If} ${Errors}
        ClearErrors
        MessageBox MB_OK|MB_ICONEXCLAMATION "O Honest Boost está aberto (como administrador) e não foi possível fechá-lo automaticamente.$\r$\n$\r$\nFeche o Honest Boost manualmente — inclusive o ícone na bandeja do sistema, ao lado do relógio — e execute o instalador novamente."
        Abort
      ${Else}
        Quit
      ${EndIf}
    ${Else}
      MessageBox MB_OK|MB_ICONEXCLAMATION "O Honest Boost continua aberto e não foi possível fechá-lo automaticamente.$\r$\n$\r$\nFeche o Honest Boost manualmente — inclusive o ícone na bandeja do sistema, ao lado do relógio — e execute o instalador novamente."
      Abort
    ${EndIf}
  ${EndIf}
!macroend

!macro customUnInstall
  !insertmacro HBKillApp
!macroend
