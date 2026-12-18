# Validação das Otimizações — Honest Boost

Data: 2026-12-18 · Cópia: `~/workspace/honest-boost-fixes` (sem commit)
Método: leitura integral de `catalog.js`/`optimizationEngine.js`/`registry.js`/`presets.js`,
sondas **somente leitura** no PC do usuário via SSH (Windows 11 25H2, build 26200, edição
Professional, pt-BR; RTX 3050, 12 processadores lógicos) e teste com mocks em Node
(`~/workspace/hb-validacao-test.js`, 99 verificações, todas passando).
Nenhuma otimização foi aplicada no PC do usuário.

## Números

| | |
|---|---|
| Total no catálogo | **33** (16 recomendadas + 17 opcionais) |
| Executáveis (`apply`) | 27 |
| Guias manuais (`kind: 'guide'`) | 6 |
| OK sem alteração | **10** |
| Corrigidas | **23** |
| Removidas/desativadas | **0** (nenhuma receita removida; presets ajustados, ver abaixo) |

A causa raiz da maioria das quebras: **saídas localizadas do Windows pt-BR**
(`sc.exe` → `ESTADO`/`TIPO_DE_INICIO`, `powercfg` → "GUID do Esquema de Energia",
DISM → `Estado : Habilitado`) tratadas com regexes só em inglês, mais IDs de winget
inexistentes e dois alvos errados (MouseKeys e launch options do Steam).

## Inventário e veredito por receita

| id | tipo | apply / revert / detecção | veredito |
|---|---|---|---|
| `visual-effects` | registro HKCU | `VisualFXSetting=2` / snapshot / lê o valor | OK (mensagem agora avisa que precisa relogar) |
| `game-dvr` | registro HKCU | 4 valores / snapshot / só lia 1 | **Corrigida**: status confere `GameDVR_Enabled` + `AppCaptureEnabled` (PARTIAL); resumo cita o FSE |
| `power-plan-ultimate` | powercfg | ver abaixo | **Corrigida (crítica)** |
| `hibernation-off` | powercfg `-h` | falha virava sucesso | **Corrigida**: falha sem efeito = `ok:false` |
| `telemetry` | serviços + políticas | status "parado = aplicado" | **Corrigida**: status por tipo de início dos 2 serviços; apply confere e reporta recusa |
| `flushdns` | manutenção | sem revert | **Corrigida**: revert próprio + falha honesta |
| `sfc-dism` | manutenção | SFC antes do DISM, sem revert | **Corrigida**: DISM → SFC (ordem Microsoft), revert próprio, `ok` honesto |
| `recall-off` | DISM feature | status só em inglês, sem `/NoRestart` | **Corrigida**: parser pt-BR/en, `/NoRestart`, cache de status 60s, falha honesta |
| `perfboost-mode` | powercfg | status usava `/getacvalueindex` (não existe) | **Corrigida**: valor via `/query`; snapshot do valor anterior p/ revert |
| `msconfig-cores` | bcdedit | gravava `numproc 0` (inválido) | **Corrigida**: `numproc = nº de processadores lógicos` |
| `bios-settings` | guia | — | OK |
| `spacesniffer` | winget | ID `JeroenK.SpaceSniffer` **não existe** | **Corrigida**: `UderzoSoftware.SpaceSniffer` |
| `process-lasso` | winget | ID `Bitsum.ProcessLasso` não encontra com `-e` | **Corrigida**: `BitSum.ProcessLasso` |
| `runtimes-throttlestop` | winget | ID `TechPowerUp.VisualCppRedistAIO` **não existe** | **Corrigida**: `abbodi1406.vcredist` + `Microsoft.DirectX`; revert próprio |
| `gpedit-enable` | DISM pacotes | ver abaixo | **Corrigida (crítica)** |
| `cs2-cvars` | Steam | gravava no registro (Steam ignora) | **Corrigida (crítica)**: escreve no `localconfig.vdf` |
| `parkcontrol` | guia | — | OK |
| `services-safe-disable` | serviços | em pt-BR não desativava nada | **Corrigida (crítica)** |
| `games-task-regs` | registro HKLM | status lia 1 de 4 valores | **Corrigida**: status confere os 4 (PARTIAL) |
| `system-responsiveness` | registro HKLM | `=1` correto (0 voltaria a 20) | OK |
| `memory-compression` | MMAgent | apply **alternava** o estado | **Corrigida**: desativa deterministicamente + snapshot; nome mudou p/ "Desativar Memory Compression" |
| `ndu-disable` | serviço | status "parado = aplicado" | **Corrigida**: status por tipo de início + snapshot |
| `igpu-vram` | registro HKLM | condição aceitava AMD, chave é Intel | **Corrigida**: condição só Intel; status exige valor > 0 |
| `mpo-disable` | registro HKLM | `DisableMultiplaneOverlay=1` | OK |
| `dynamic-tick` | bcdedit | falha virava sucesso | **Corrigida**: falha honesta, `{current}` consistente |
| `steam-launch` | guia | — | OK |
| `games-task-gpu31` | registro HKLM | `GPU Priority=31` | OK (conflito de snapshot com `games-task-regs`: ver pendências) |
| `cs2-launch` | guia | — | OK |
| `temp-cleanup` | PowerShell | MB subestimado, sem revert | **Corrigida**: mede tamanho recursivo; revert próprio |
| `mouse-accel-off` | registro HKCU | status lia 1 de 3 valores | **Corrigida**: status confere os 3 (PARTIAL) |
| `winscript` | guia | — | OK |
| `msi-utility` | guia | — | OK |
| `mousekeys` | registro HKCU | valor `MouseKeys` **não existe** | **Corrigida**: usa `Flags` bit 0 preservando os outros bits |

## Correções críticas em detalhe

### `power-plan-ultimate` — criava esquemas órfãos e nunca ativava (pt-BR)
Os regexes exigiam `Power Scheme GUID:`; em pt-BR a saída é
`GUID do Esquema de Energia: ... (Nome)`. Resultado: o snapshot do plano anterior nunca
era salvo (revert rebaixava p/ Equilibrado), o GUID do esquema duplicado não era lido e o
`/setactive` apontava p/ o GUID-modelo inexistente — plano nunca ativado, mas **cada
Aplicar criava um esquema novo**. Evidência no PC: **47 esquemas "Desempenho Máximo" de
53 esquemas** (ativo: "Alto desempenho"). Correção: parser por GUID + nome entre
parênteses (independente de idioma), reaproveita esquema Ultimate existente, não duplica
se já ativo, snapshot apagado no revert, esquema criado pelo app é removido no revert,
status só conta Ultimate ("Alto desempenho" não é mais "Aplicado").

### Serviços (`telemetry`, `services-safe-disable`, `ndu-disable`) — mortos em pt-BR
`scState` só aceitava `STATE`; em pt-BR é `ESTADO`. Status sempre "indisponível" e
`services-safe-disable` pulava todos os serviços reportando sucesso. Além disso,
"parado" ≠ "desativado": RemoteRegistry/PhoneSvc/SCardSvr/RemoteAccess já nascem
parados no Windows 11 (status antigo = APPLIED num PC novo), e o revert chutava
"Manual" p/ todos — RemoteRegistry/RemoteAccess nascem **Disabled**, ou seja, o revert
deixava o PC mais exposto que o original. Correção: parsers pt-BR/en, status por
`sc qc` (tipo de início) com PARTIAL, snapshot do tipo de início original por serviço
(`services-snapshot.json`), apply confere o resultado e reporta recusa do Windows.

### `cs2-cvars` — gravava onde o Steam não lê
Launch options reais ficam em `userdata\<conta>\config\localconfig.vdf`. Conferido no
PC: registro com a string completa do app, `localconfig.vdf` com `LaunchOptions ""` —
efeito zero. Correção: parser/editor de VDF (bloco `apps` → `730`, sem tocar outros
jogos), snapshot do valor anterior por conta, recusa aplicar/reverter com o Steam
aberto (ele sobrescreve o arquivo ao sair), status lê o VDF.

### `gpedit-enable` — revert perigoso no Pro
Sem guarda de edição: no Professional (PC do usuário, `gpedit.msc` já presente) o apply
instalava pacotes à toa e o **revert removia os pacotes legítimos de Group Policy**.
Correção: edição Pro/Enterprise/Education/Server = apply no-op informado e revert
recusado; no Home instala maior versão por idioma (neutro + pt-BR/en-US) dos pacotes
ClientTools/ClientExtensions **e variantes WOW64** com `/NoRestart`, sucesso só se
`gpedit.msc` existir depois; status checa o arquivo (instantâneo) em vez de
`DISM /Get-Packages` (dezenas de segundos a cada abertura do catálogo).

### `mousekeys` — valor inexistente
O Windows usa `Flags` (REG_SZ numérico, bit 0 = ligado; padrão 62). A receita criava um
valor `MouseKeys` ignorado pelo sistema e o status lia esse mesmo valor — "Aplicado"
sem efeito. Correção: limpa o bit 0 preservando os demais bits; status lê `Flags`
(no PC: `Flags=62`, ou seja, já desligado de fábrica).

### Winget — 3 de 4 IDs errados
Conferido com `winget show/search` no PC: `JeroenK.SpaceSniffer` e
`TechPowerUp.VisualCppRedistAIO` não existem; `Bitsum.ProcessLasso` não casa com `-e`
(o ID é `BitSum.ProcessLasso`); `Microsoft.DirectX` estava certo. IDs corrigidos p/
`UderzoSoftware.SpaceSniffer`, `BitSum.ProcessLasso`, `abbodi1406.vcredist`.
Instalação agora usa `--silent --disable-interactivity`, aceita acordos, trata
"já instalado" (mensagem localizada + código `-1978335189`) como sucesso, status com
cache de 60s e timeout — antes um prompt de acordo podia travar o status por 180s.

### Demais correções
- `perfboost-mode`: `powercfg /getacvalueindex` não existe (confirmado: "Parâmetros
  inválidos") — status sempre OFF. Valor AC lido do `/query` (índices atuais em hex);
  revert devolve o valor anterior salvo, não chuta 1.
- `msconfig-cores`: `numproc 0` não é valor válido/documentado; agora grava o nº de
  processadores lógicos (equivalente ao msconfig).
- `memory-compression`: apply alternava ligado/desligado (aplicar 2x desfazia, revert
  alternava de novo) e falha do `Get-MMAgent` virava "desligado" → apply ligava sem
  saber. Agora desativa, com snapshot do estado anterior e `null` em falha.
- `recall-off`: feature `Recall` existe e está **Habilitado** no PC; status parseava só
  inglês e o apply sem `/NoRestart` podia travar pedindo reinicialização.
- Falhas que viravam sucesso (`hibernation-off`, `dynamic-tick`, `flushdns`, winget,
  serviços): agora retornam `ok:false` com motivo (o engine já respeita `result.ok`).
- `sfc-dism`: ordem DISM → SFC. `temp-cleanup`: tamanho recursivo real.
- Receitas sem revert (`flushdns`, `sfc-dism`, `temp-cleanup`, `runtimes`) ganharam
  revert próprio explicativo — sem isso o handler `opt:remove` caía no
  `restoreRegistry()` geral (rollback de TODO o snapshot ao "remover" um flush de DNS).

## `registry.js`, `optimizationEngine.js`, `presets.js`

- **registry.js**: `reg.exe` via `SystemRoot` (não mais `C:\Windows` fixo);
  `snapshotValue` só trata "não localizado" como valor inexistente — outro erro
  (acesso negado) agora propaga em vez de virar `exists:false`, que faria o
  `restorePaths` **apagar um valor pré-existente**; apagar valor já ausente conta como
  restaurado e limpa o snapshot.
- **optimizationEngine.js**: condição não verificável (scan falhou) agora **pula** a
  receita em vez de aplicar às cegas (ex.: chave Intel de VRAM em PC AMD); `applyBatch`
  deduplica IDs; `applyAll` exclui receitas `slow` como o 1-clique já fazia.
- **presets.js**: instalações winget (SpaceSniffer/Process Lasso/runtimes) fora dos
  presets — download/instalação de terceiros é opt-in individual, não efeito de um
  clique em "Performance Máxima"; `temp-cleanup` fora (a lista `cleaning` já limpa
  temporários); plano Desempenho Final fora do preset **Notebook** (só drena bateria);
  `services-safe-disable` (risco MEDIUM, desliga cartão inteligente etc.) fora de
  Equilibrado/Streaming/Notebook, mantido em Máxima/Competitivo.

## Teste

`node ~/workspace/hb-validacao-test.js` — mocks de `electron`/`child_process` simulando
Windows pt-BR (saídas localizadas reais, serviços, esquemas, DISM, winget, VDF do
Steam): **99 verificações, 0 falhas**. Cobre inventário, parsers, apply/revert/status
das 23 corrigidas e das de registro, engine (guia/admin/safeMode/condição/dedupe) e
presets. `node --check` limpo nos 4 arquivos alterados.
Arquivos alterados: `desktop/src/catalog.js`, `desktop/src/registry.js`,
`desktop/src/optimizationEngine.js`, `desktop/src/presets.js` + este relatório.
UI, `main.js`/`preload.js` e módulos de RAM/serviços de outra frente: **não tocados**.

## Pendências / observações (não corrigidas aqui)

1. **47 esquemas "Desempenho Máximo" duplicados no PC do usuário** — lixo criado pelo
   bug antigo. Não apaguei nada (só leitura). Limpeza sugerida, com OK dele:
   manter 1 e `powercfg /delete <guid>` nos demais (ou um botão no app).
2. **`main.js` `opt:remove`**: receita sem `revert` cai em `restoreRegistry()` (rollback
   geral). Mitigado dando revert a todas as receitas atuais, mas o handler continua
   perigoso p/ receita futura — trocar o fallback por erro explícito. (Não mexi:
   outra frente está no `main.js`.)
3. **`recommendationEngine.js`**: status sequencial de 33 receitas a cada
   `catalog:list` (mitigado: gpedit instantâneo, cache em recall/winget); nível
   `PARTIAL` sem rótulo em `LEVEL_LABELS` (cai no `label` da receita, funciona).
4. **Conflito de snapshot** `games-task-regs` × `games-task-gpu31`: compartilham
   `GPU Priority`; reverter uma consome o snapshot e a outra não restaura esse valor
   (restaura os demais). Impacto pequeno, comportamento documentado.
5. `visual-effects` só grava `VisualFXSetting=2` (sem `UserPreferencesMask`/flags
   individuais): efeito parcial até relogar/abrir as opções de desempenho.
6. `AllowTelemetry=0` só é o nível "Security" em Enterprise/Education; no Pro o
   Windows trata como 1 — a receita reduz, não zera, a telemetria nessa edição.
7. `gpedit-enable` no Windows **Home** não foi testado (PC é Pro): caminho DISM
   revisado e pacotes conferidos em `servicing\Packages`, mas sem prova em Home.
8. Validade das cvars de CS2 (`+battery_saver`, `+r_drawtracers_firstperson` etc.) não
   verificada dentro do jogo — o mecanismo de escrita agora é o certo.
9. Status de `runtimes-throttlestop` depende da correlação do winget com o pacote
   instalado (`abbodi1406.vcredist`); se o instalador não registrar entrada
   correlacionável, o status pode ficar OFF mesmo instalado.
10. IDs de `cleaning` dos presets (`temp-files`, `prefetch`, …) pertencem a outro
    módulo/frente — não validados aqui.
11. O arquivo `/tmp/hb-ssh-config` sumiu no meio da validação; recriei com os mesmos
    parâmetros (host/usuário/proxy) p/ concluir as sondas de leitura.
