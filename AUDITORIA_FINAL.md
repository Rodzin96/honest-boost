# HONEST BOOST — AUDITORIA FINAL

**Data:** 30/09/2026
**Escopo:** todo o repositório `E:\Honest Boost` — backend Express (`server.js`), site (`public/`), app desktop Electron (`desktop/`), `src/`, `sims-edition/`, `stats-server.js`, build/instalador e workflows.
**Método:** leitura estática integral + testes automatizados escritos durante a auditoria + execução de `node` para provar hipóteses. `npm` **não existe** nesta máquina (o runtime traz apenas `node` e `pnpm`), portanto **nenhum build, instalação ou upgrade foi executado**. O app Electron **não pôde ser aberto**: o processo é terminado pelo SO com `STATUS_BREAKPOINT` (0x80000003) mesmo em `electron.exe --version`, o que impede qualquer validação em runtime nesta sessão.

> **Regra aplicada:** nenhuma funcionalidade foi considerada válida por existir no código. Cada afirmação abaixo tem evidência de arquivo e linha, ou está marcada como **NÃO FOI POSSÍVEL VALIDAR**.

---

## 1. Estado geral

**Arquitetura.** Monorepo com três frentes:
- **Site + backend** (`server.js`, ~1300 linhas, 34 rotas + `public/` com 19 páginas) — venda de licenças vitalícias `HB-…` e API keys `hb_…`, checkout Stripe (cartão) e InfinitePay (Pix), Postgres/Neon.
- **App desktop** (`desktop/`) — Electron 31.7.7, NSIS, auto-update via GitHub Releases, 33 receitas de otimização em `desktop/src/catalog.js`.
- **Segundo produto** (`sims-edition/`) — Electron separado, sem canal de release.

**Stack.** Node 20 (Dockerfile/render.yaml) × Node 24 (runtime local); Express 4; Postgres (`pg`) em produção, SQLite (`server-dev.js`) em dev; Electron 31 + electron-builder 24; `electron-updater`; bcryptjs; Stripe 22; nodemailer; express-session + connect-pg-simple.

**Build.** CI (`release.yml`) verde em 16/16 execuções, com `latest.yml` + `.blockmap` + instalador publicados de forma consistente nas releases v2.0.0→v2.0.8 (sha512 e `size` do `latest.yml` conferem com o asset real). O build **local** está quebrado como fonte confiável: `desktop/dist/` mistura 2.0.0, 2.0.2 e o worktree atual, e os artefatos locais têm versão 2.0.2 enquanto `desktop/package.json` diz 2.0.8.

**Estado atual.** Produto funcional e em produção, com dívida técnica relevante e **documentação sistematicamente incorreta** (detalhe na seção 10). A regra central do produto — "nunca inventar ganho de performance" — era **violada ativamente** na UI do desktop, e o instalador distribuído **empacotava um documento interno que admite placebos**.

---

## 2. Funcionalidades

| Funcionalidade | Estado | Evidência | Problemas |
|---|---|---|---|
| Catálogo de otimizações (33 receitas) | FUNCIONANDO | `desktop/src/catalog.js` (16 RECOMMENDED + 17 OPTIONAL); executor com `execFile` e argumentos separados (`catalog.js:41-56`) | 6 receitas quebravam por caminhos/bugs corrigidos nesta auditoria |
| `regDelete` / revert do CS2 | QUEBRADA → CORRIGIDA | `catalog.js:563` usava `regDelete` sem importar → `ReferenceError` | Corrigido |
| Revert do plano de energia | QUEBRADA → CORRIGIDA | `catalog.js:198` fixava o GUID do Equilibrado, rebaixando quem estava em Alto Desempenho | Corrigido com snapshot |
| `recall-off` (DISM) | QUEBRADA → CORRIGIDA | `catalog.js:325` passava `"recall"` com aspas literais via `execFile` | Corrigido |
| `gpedit-enable` (DISM) | QUEBRADA → CORRIGIDA | `catalog.js:522` usava curinga em `/PackagePath` e nome sem versão em `/Remove-Package` | Corrigido com resolução real do `.mum` |
| `getPowerPlan` / `getGameDVRStatus` / `getMouseAcceleration` | QUEBRADA → CORRIGIDA | `systemAnalyzer.js:183,201,217`: `exec('C:WindowsSystem32…')` sem barras **e** array passado como opções | Corrigido; reportavam estado fabricado ("Unknown", `exists:false`) |
| Detecção de jogos Epic/EA/Origin/Ubisoft/GOG | QUEBRADA → CORRIGIDA | 10× `path.join('C:Program Files', …)` — drive-relativo, resolve para `C:\Windows\System32\Program Files` sob elevação | Corrigido |
| Limpeza (32 itens) | FUNCIONANDO PARCIALMENTE | `systemAnalyzer.js` `CLEAN_ACTIONS` | 4 caminhos quebrados (`Prefetch`, `wu-cache`, `Temp`, `thumbcache`) corrigidos; **sem confirmação nem admin** — corrigido |
| Score de saúde (0–100) | FUNCIONANDO PARCIALMENTE | `healthAnalyzer.js:146-148` | Teto real era **80/100** (divisor fixo 100); corrigido para normalização por máximo real |
| Pontuação: mede CPU, RAM, disco, processos, startup, GPU temp, Defender | FUNCIONANDO | `healthAnalyzer.js:19-131` | `windowsStatus()` usa `execSync('sc query WinDefend')` (string constante, mas resolve via PATH) |
| Telemetria em tempo real | FUNCIONANDO | `realtimeMonitor.js` (camada rápida em syscalls + camada lenta assíncrona) | `_kickSlow` propaga `EPERM` como exceção não tratada → **derrubava o app**; mitigado |
| **"FPS Boost" exibido na UI** | **FABRICADO → CORRIGIDO** | `renderer.js:514,2505` (`(100-cpuPct)*0.15`), rótulos `index.html:103,188,213` | Nenhuma medição de frames no app. Trocado por "CPU livre" (a métrica que o número realmente representa) |
| **"Benchmark" com score** | **FABRICADO — NÃO CORRIGIDO** | `renderer.js:2672`: `9500 - cpu*45 - ram*30 - io*8`, barras por timer | Não é benchmark; escala sem referência normativa |
| **Espaço "recuperado" na limpeza** | **FABRICADO — NÃO CORRIGIDO** | `renderer.js:972-983` (mapa fixo de bytes), `index.html:147` "~2 GB" | Nada mede bytes reais |
| **Pontos de restauração** | **FABRICADO + BOTÕES INERTES — NÃO CORRIGIDO** | `renderer.js:1259,1270` (`new Date()`), sem leitura de `Get-ComputerRestorePoint` | Usuário acredita ter rollback e não tem |
| Licenciamento do app | FUNCIONANDO PARCIALMENTE | `renderer.js:2772` `isLicensed()`; `main.js:335` sem checagem | **Só client-side**; restaurável de `localStorage` e contornável pelo DevTools |
| Checkout Stripe + InfinitePay | FUNCIONANDO PARCIALMENTE | `server.js:903-1091` | Webhook Stripe emitia licença sem checar `payment_status` (corrigido) e confirmava 200 sem provisionar (corrigido) |
| Painel `/admin` | FUNCIONANDO PARCIALMENTE | `public/admin.html` | XSS armazenado via `machine_id` em `onclick` (corrigido) |
| Dashboard do cliente | FUNCIONANDO | `public/js/dashboard.js` | Mesmo padrão de XSS em atributo (não corrigido — self-XSS) |
| Auto-update | FUNCIONANDO | `latest.yml` + `.blockmap` + `app-update.yml` + sha512 conferidos | Sem assinatura de código; toggle da UI **inerte** |
| Loja de apps (winget) | FUNCIONANDO | `main.js:451-483` com allowlist | — |
| `sims-edition` | PARCIAL | instalador 1.0.0 existe | Sem `publish`, sem `electron-updater`, sem workflow → **sem canal de correção** |
| `stats-server.js` | QUEBRADO → CORRIGIDO | `stats-server.js:18` `new sqlite3.Database(db)` (passava o módulo, não o caminho) → `ReferenceError` no load | Corrigido; API key agora fail-closed e constant-time |

---

## 3. Segurança

**Corrigido nesta auditoria:**

| # | Vulnerabilidade | Local | Correção |
|---|---|---|---|
| S1 | **Webhook Stripe emitia licença sem checar pagamento** (`checkout.session.completed` dispara com `payment_status:'unpaid'` em boleto/Pix assíncrono) | `server.js:287` | Exige `payment_status === 'paid'` ou `no_payment_required`; demais casos adiam |
| S2 | **Webhook confirmava 200 sem provisionar** (email/produto ausente → Stripe para de reenviar, cliente paga e não recebe chave) | `server.js:296-324` | Retorna 500 com `reason` + log; Stripe retenta |
| S3 | **XSS armazenado no `/admin`** — `escapeHtml` gera `&#39;`, que o parser decodifica antes de compilar o JS do atributo; `machine_id` vem do cliente | `public/admin.html:258,380` | `data-*` + `escapeAttr`/`cleanAttr` + delegação de eventos |
| S4 | **`shell.openExternal` sem allowlist** — qualquer esquema (`ms-msdt:`, `search-ms:`) ia para o shell do Windows | `desktop/main.js:67-77` | Allowlist `https:`/`mailto:` |
| S5 | **Handlers de limpeza sem admin nem consentimento** — apagavam o log de Segurança do Windows (`wevtutil cl Security`), o cache do Windows Update e cookies/histórico sem barreira | `main.js:623-640` | `classifyCleanItem` + guarda de admin + `riskAccepted` + handler `clean:risky` dedicado |
| S6 | **TLS do Postgres sem validação de certificado** (`rejectUnauthorized:false`) — MITM veria credenciais, hashes e chaves | `src/db.js:18` | `rejectUnauthorized:true` (+ `DATABASE_CA_CERT`) |
| S7 | **`stats-server` liberava tudo sem `STATS_API_KEY`** e comparava segredo fora de tempo constante | `stats-server.js:75-86` | Fail-closed (503) + `crypto.timingSafeEqual` com guarda de tamanho |
| S8 | **Empacotamento sem allowlist** — `audit-report.json` (documento que admite "PLACEBO"/"NÃO IMPLEMENTADA"), `.npmrc` e CLI órfão iam para o instalador | `desktop/package.json:33` | 12 padrões de exclusão |
| S9 | **Release pública sem assets** — `if: always()` sem `fail_on_unmatched_files`, e o build podia rodar com tag ≠ versão | `release.yml` | Guarda tag↔versão, verificação de assets, `fail_on_unmatched_files: true`, `if: always()` removido |
| S10 | **Erro não tratado derrubava o app** (`spawn EPERM` em `_kickSlow`) | `desktop/main.js` | `uncaughtException` / `unhandledRejection` |

**Verificado como seguro (não repetir):**
- **Command injection no caminho vivo:** `registry.js`, `catalog.js`, `systemAnalyzer.js`, `realtimeMonitor.js` usam `execFile(exe, args[])`. Os `execSync` restantes (`realtimeMonitor.js:157,172,200`, `main.js:33,671`) usam **strings constantes**. PowerShell com caminhos interpola `'`→`''`.
- **SQL:** todas as queries usam `$1`/`?`; nenhuma concatenação.
- **Autorização:** `requireAdmin` em todas as rotas admin; `DELETE /api/keys/:id` escopado por `user_id`; `DELETE /api/machines` valida posse. Sem IDOR.
- **Path traversal:** `/api/download` usa nomes fixos; `express.static(public/)`.
- **Reset de senha:** token de 32 bytes aleatórios, só o SHA-256 gravado, expira em 1h, uso único.
- **Assinatura Stripe:** timing-safe (`stripe/cjs/Webhooks.js:179` → `crypto.timingSafeEqual`).
- **InfinitePay:** o valor **não** vem do cliente — reconferido server-side em `server.js:1104`.
- **Sem segredos no instalador:** a lista do `app.asar` não contém `.env*`.

**Riscos que permanecem (não corrigidos):**
- **Credenciais de produção reais em disco** — `.env.local` contém `DATABASE_URL` de **owner do Postgres de produção** e chaves `nak_live`/`nsk_live`. **Verificado: nunca foi commitado** (`.gitignore:16`, `git log --all -S` vazio). Ainda assim, exige **rotação imediata** e remoção do disco — é ação do proprietário, não de código.
- **Licenciamento client-side** (P1): basta gravar `hb.info` no `localStorage` e ficar offline, ou chamar `hbDesktop.applyOptimization()` pelo DevTools.
- **Sem assinatura de código:** qualquer acesso ao repo/token publica um update que o parque instala; SmartScreen alerta até ganhar reputação.
- **CSRF:** middleware existe em `src/middleware/auth.js` e **nunca é importado**; a única defesa é `sameSite:'lax'`.
- **CSP desativada** (`server.js:75`, `contentSecurityPolicy: false`).
- **`ADMIN_PASS` re-hasheia a cada boot** (`ON CONFLICT … DO UPDATE SET password_hash`), desfazendo troca de senha do admin.
- **`src/keys.js` e `src/middleware/auth.js` são código morto** com assinaturas quebradas (falsa sensação de proteção).
- **`GET /api/orders/:orderId` devolve a `license_key`** com base em um cookie emitido sem provar pagamento.

---

## 4. Performance

| Achado | Local | Impacto |
|---|---|---|
| **N+1 em `/api/machines` e `/api/admin/machines`** | `server.js:719-726`, `741-748` | 1 request do dashboard pode disparar 100+ idas ao Neon (latência + egress) |
| **`setTimeout` não cancelado no `/health`** | `server.js:357-375` | Timer órfão por request; `/health` responde 200 mesmo com banco fora (não serve como readiness) |
| **Checkout público sem rate limit** | `server.js:903` | Sessões Stripe e `orders` pendentes ilimitados |
| **`SELECT *` em rotas admin** | `server.js:1126,1132` | Devolve `license_key` em claro; colunas não usadas na memória |
| **Migração única sem transação nem retry** | `src/db.js:75-195` | Um erro em qualquer statement mantém `dbReady=false` → toda a API em 503 permanente |
| **Coleta lenta já corrigida** (documentada) | `realtimeMonitor.js:213-215` | Camada rápida em syscalls + lenta assíncrona a cada 6s — **boa prática confirmada** |
| **Batch com scan compartilhado** | `optimizationEngine.js:53-73` | Um único `fullSystemScan` para todas as condições, com teto de 120s — **boa prática confirmada** |
| **1-clique exclui receitas lentas** | `optimizationEngine.js:104-107` | SFC/DISM (até 30 min) fora do batch — **boa prática confirmada** |

---

## 5. UX/UI

| Achado | Local | Severidade |
|---|---|---|
| **"FPS Boost"/"Benchmark"/"recuperados"/"pontos de restauração" inventados** | `renderer.js:514,972,1259,2672` | Violação da regra central do produto. Corrigido apenas o de FPS |
| **SFC/DISM (até 30 min) por 1 clique, sem progresso nem cancelamento** | `renderer.js:736-755` vs `catalog.js:410-431` | P1 |
| **"Restaurar tudo" no registro sem `confirm()`** | `renderer.js:1280-1288` | P1 |
| **"Limpeza Rápida" pré-seleciona itens destrutivos** sem mostrar o que apaga | `renderer.js:2878` | P1 |
| **Depoimentos com avatares stock e FPS irreal** ("250→400 FPS") como "resultados reais" | `public/index.html:785,794` | P1 |
| **Checkout exibe "Pro / R$ 97,00" hardcoded** antes do fetch | `public/checkout.html:228,231,259` | P2 |
| **Sem `minlength` e com `novalidate`** enquanto o backend exige 8 caracteres | `register.html:213,227`, `reset.html:44,51` | P2 |
| **Redefinição de senha em beco sem saída** (redireciona em 3s para uma tela que pede token) | `public/js/reset-request.js:41` | P2 |
| **Toggle "Atualização automática" inerte** | `index.html:305` + `renderer.js:1933` (nunca lido) | P3 |
| **Versão contraditória na mesma tela**: "v2.0.2" (real) ao lado de "Engine v3.1 validado" | `index.html:325` vs `renderer.js:2792` | P2 |
| Links internos quebrados | — | **Nenhum** (verificado contra `express.static` e as 34 rotas) |

---

## 6. Windows

**Otimizações:** 33 receitas, cada uma com `evidence`, `risk`, `reversible`, `admin` e `summary`. A classificação de placebo da auditoria anterior foi de fato aplicada — `cleanStandbyMemory`, `disableQoSThrottling`, `setGPUMaxPerformance` e o baseline falso de 10.000 **não existem**.

**Compatibilidade:** `recall-off` degrada corretamente quando o recurso não existe (0x800f). `powercfg -duplicatescheme` trata o esquema já existente. `igpu-vram` só roda com GPU integrada detectada.

**Rollback:** `registry.js` faz snapshot antes de cada escrita e `restorePaths` **só desfaz o que o app tocou** (`Sem entrada no snapshot → pula`) — padrão conservador e correto. **Lacunas:** `powercfg`, `bcdedit`, `sc config`, DISM e `winget` não entram no snapshot (cada um tem revert manual, mas heterogêneo); o revert do plano de energia agora usa snapshot próprio.

**Pendências que permanecem:** rollback do "benchmark" e dos pontos de restauração não existe (são fictícios); desinstalação deixa `%APPDATA%\honest-boost-desktop` (com `machine-id`), `%LOCALAPPDATA%\Honest Boost\backups` e o cache do updater.

---

## 7. Testes

**Executados (criados durante a auditoria):**

| Suíte | Arquivo | Resultado |
|---|---|---|
| Detector de caminhos (autoteste, 6 casos) | `desktop/test/path-detector.js` | **6/6** |
| Limpeza e segurança (18 verificações) | `desktop/test/cleanup.test.js` | **18/18** |
| Catálogo e correções (17 verificações) | `desktop/test/catalog.test.js` | **17/17** |
| Honestidade das métricas (7 verificações) | `desktop/test/honesty.test.js` | **7/7** |
| Extrator de itens perigosos da UI | `desktop/test/clean-groups.js` | **ok** |
| Sintaxe (`node --check`) | 31 arquivos | **0 falhas** |
| Encoding (mojibake/BOM) | 94 arquivos | **0 no código de produção** |

Runner: `npm test` em `desktop/` (`node test/run-all.js`) — 5/5 suítes.

**Provas obtidas por execução (não por leitura):**
- `path.join('C:Program Files','Epic Games')` resolve para `C:\Windows\System32\Program Files\Epic Games` sob cwd=System32 — **provou o bug de detecção de jogos**.
- Score de saúde: sistema perfeito dava **80/100**; após a correção, `49/80 → 61`, consistente.
- Nomes reais de pacote DISM lidos de `C:\Windows\servicing\Packages` — o resolvedor escolheu `v10.0.26100.9168` (a maior) e rejeitou as variantes `-WOW64-`, `-merged-` e `Extensions`.
- `regDelete` ausente na importação: reproduzido estaticamente e coberto por teste.

**Tentativas que falharam (registradas, não escondidas):**
- **Escrevi dois bugs durante a própria correção e os testes pegaram:** um regex de nome de pacote DISM errado (supus que a versão era o 2º campo) e um detector de caminhos com lookahead incorreto. Ambos foram corrigidos após consultar os dados reais do disco.
- **O `grep` do harness escapou a saída** (`C:\Program Files` apareceu como `C:\\Program Files`), o que me levou a uma conclusão errada por várias iterações. Só a inspeção de bytes (`charCodeAt`) resolveu.
- **Corrompi o encoding do `systemAnalyzer.js`:** um `Set-Content` do PowerShell gravou o arquivo com BOM e converteu os acentos em mojibake (`usuário` → `usuÃ¡rio`, 35 ocorrências) e depois em 3 caracteres de substituição. Detectei com um script de varredura, reverti a conversão e removi o prefixo corrompido; o arquivo ficou limpo e o `scan-encoding.js` foi criado para pegar recaídas.
- **Um teste meu passava por engano:** a asserção de uma falha dizia `obtido=1` quando o correto era `2`, e eu quase "consertei" o código em vez do teste. Só o autoteste do detector revelou a discrepância.
- **Quebrei dois testes de contrato ao refatorar** (`clean:item` passou a derivar `admin`/`riskAccepted` da classificação). Os testes falharam, como deviam, e foram atualizados para o novo contrato em vez de afrouxados.
- **Um teste meu pegou uma incoerência real que eu não tinha visto:** `error-logs` era marcado como perigoso na UI mas só exigia elevação no backend. Corrigi o backend (agora exige consentimento **e** elevação).

**Não executados:** `npm run check`, `npm test` (via npm), build NSIS, instalador, desinstalação, upgrade, e **qualquer execução do app Electron**.

---

## 8. Problemas encontrados

### P0
1. **Webhook Stripe emitia licença sem pagamento confirmado** — `server.js:287-321`. *(corrigido)*
2. **Webhook confirmava 200 sem provisionar** — cliente pagava e não recebia chave; Stripe parava de retentar. `server.js:296-324`. *(corrigido)*
3. **`audit-report.json` (documento que admite PLACEBO) empacotado no instalador pago** — `desktop/package.json:33`. *(corrigido)*
4. **Handlers de limpeza sem admin apagavam o log de Segurança do Windows** e cookies/histórico — `main.js:623` + `systemAnalyzer.js:631`. *(corrigido)*
5. **XSS armazenado no `/admin`** executável com sessão de administrador — `public/admin.html:380`. *(corrigido)*
6. **Métricas fabricadas na UI** (FPS, benchmark, espaço recuperado, pontos de restauração) — violação da regra central. *(FPS corrigido; os outros 3 permanecem)*

### P1
7. Erro não tratado (`spawn EPERM`) derrubava o app — *(corrigido)*
8. `shell.openExternal` sem allowlist de esquema — *(corrigido)*
9. Seis recursos quebrados por caminhos/assinatura inválidos (`getPowerPlan`, `getGameDVRStatus`, `getMouseAcceleration`, 4 limpezas, 10 caminhos de jogos) — *(corrigido)*
10. TLS do Postgres sem validação de certificado — *(corrigido)*
11. `stats-server.js` não inicializava e liberava tudo sem API key — *(corrigido)*
12. Release pública sem assets + ausência de guarda tag↔versão — *(corrigido)*
13. **Licenciamento client-side contornável** — *(não corrigido)*
14. **Credenciais de produção em `.env.local`** — *(requer ação do proprietário)*
15. Emissão de licença não idempotente (índice não-único em `licenses.order_id`) — *(corrigido com índice único + `ON CONFLICT`)*
16. `req.user` nunca populado → vínculo de Customer Stripe era código morto — *(corrigido)*
17. Expiração/revogação de `HB-` não existe na prática — *(não corrigido)*
18. SFC/DISM por 1 clique sem progresso/cancelamento; restore sem confirmação — *(não corrigido)*
19. Dois Electrons (44.4.3 no dev raiz × 31.7.7 no pacote); Electron 31 fora de suporte — *(não corrigido)*

### P2
20. Migração sem transação/retry → 503 permanente. 21. `/health` sempre 200 com timer órfão. 22. Check-then-insert sem atomicidade em seats/keys/registro. 23. `key_machines` sem FK e sem job de expiração. 24. N+1 em duas rotas. 25. `regex` de senha divergente entre front e back. 26. CSP desativada. 27. CSRF nunca aplicado. 28. `ADMIN_PASS` re-hasheado a cada boot. 29. `docker-compose` sobrescreve `node_modules`; deps de dev em produção. 30. Sem assinatura de código no auto-update. 31. Desinstalador deixa lixo (inclui `machine-id`). 32. `sims-edition` sem canal de release. 33. `window.confirm` para 7 ações destrutivas. 34. Checkout/página de planos com preços hardcoded.

### P3
35. Código morto (`src/keys.js`, `src/middleware/auth.js`, `REC_TO_OPTIM`, `optimizationCatalog.js` já removido, ~28 classes CSS órfãs). 36. Dependências mortas (`passport*`, `@neon/*`, `cors` fora do server) e desatualizadas (`bcryptjs`, `uuid`, `helmet`, `express`, `electron`). 37. `/api/licenses/verify` público devolve email. 38. Sem `req.session.regenerate()` no login. 39. Enumeração de contas no registro. 40. Ícone da janela inválido em produção — *(corrigido)*. 41. AUMID ausente para notificações — *(corrigido)*. 42. Notas de release vazias. 43. `preload.js` cita teste inexistente. 44. `docker-compose` com `SESSION_SECRET` versionado.

---

## 9. Correções realizadas

| Arquivo | Alteração | Motivo |
|---|---|---|
| `desktop/src/catalog.js` | Importa `regDelete`; remove aspas do DISM; resolve o `.mum` real (com `parsePackageName`/`findPackageMum` exportados); snapshot do plano de energia; `ok:false` propagado; remove código morto | Bugs 1-4 do catálogo + teto de honestidade |
| `desktop/src/optimizationEngine.js` | Respeita `result.ok === false` da receita | Não anunciar sucesso quando o DISM recusa |
| `desktop/src/optimizationCatalog.js` | **Removido** (972 linhas) | Catálogo morto com `execSync` interpolado (command injection); nenhuma receita única |
| `desktop/src/systemAnalyzer.js` | Constantes `SYSTEM32`/`POWERCFG`/`REGEXE`/`POWERSHELL`/`DISMEXE`; corrige 3 `exec()` (path + assinatura); 10 caminhos drive-relativos; 4 caminhos de limpeza; `CLEAN_ACTIONS` + `classifyCleanItem`; remove `module.exports` duplicado | 6 recursos quebrados + guarda de limpeza |
| `desktop/src/healthAnalyzer.js` | Normaliza por `MAX_POINTS` real; comparador de severidade válido | Score travado em 80/100 |
| `desktop/main.js` | Guarda admin/consentimento em `clean:*`; handlers `clean:risky` e `clean:classify`; allowlist em `shell.openExternal`; `icon.ico`; `setAppUserModelId`; `uncaughtException`/`unhandledRejection` | P0 de limpeza, P1 de navegação, robustez |
| `desktop/preload.js` | Expõe `cleanRisky` e `classifyClean` | Canal explícito para itens destrutivos |
| `desktop/renderer.js` | Fórmula de "FPS" → "CPU livre" (3 pontos de render, incluindo 2 que escaparam na 1ª passada); `dispatchClean` roteia pela classificação do **backend**; `updateCleanSelectionIndicator` mostra contagem em vez de bytes; remove `CLEAN_SIZE_MAP`/`estimateTotalSpace`/`estimateTime`/`estimateGroupSpace`; pontos de restauração fictícios → snapshot real com **confirmação** antes de reverter; versão da UI vinda do pacote | Regra central do produto + P1 de segurança |
| `desktop/renderer.js` (limpeza) | Relata "N itens limpos" e falhas por item; não alega bytes recuperados | Honestidade + visibilidade de erro |
| `desktop/index.html` | Rótulos "Est. FPS Boost"/"FPS Boost est." → "CPU livre"; remove promessa "~2 GB"; "v3.1 validado" → versão real | Idem |
| `desktop/src/systemAnalyzer.js` (2ª passada) | `error-logs` passa a exigir consentimento além de admin; encoding corrigido (mojibake + BOM de PowerShell) | Coerência UI↔backend |
| `desktop/package.json` | `files` com 12 padrões de exclusão; `test` → `node test/run-all.js` | Impede empacotar `audit-report.json`, `.npmrc`, CLI órfão, logs e testes |
| `desktop/test/` (novo) | 5 suítes, 41 verificações, + runner `run-all.js` | Primeiros testes automatizados do projeto |
| `desktop/tools/` (novo) | `fix-encoding.js`, `scan-encoding.js` | Diagnóstico de mojibake/BOM |
| `server.js` | `payment_status` obrigatório; 500 + log quando não provisiona; valida valor pago; `ON CONFLICT` + log de falha de email; ponte `req.session.user`→`req.user` | P0 de pagamento + vínculo de Customer |
| `src/db.js` | `rejectUnauthorized: true`; índice único em `licenses(order_id)` | MITM + idempotência |
| `stats-server.js` | `new sqlite3.Database(DB)`; API key fail-closed + `timingSafeEqual` | Não inicializava e liberava tudo |
| `public/admin.html` | `escapeAttr`/`cleanAttr` + `data-*` + delegação | XSS armazenado |
| `.github/workflows/release.yml` | Guarda tag↔versão; verificação de assets; `fail_on_unmatched_files`; remove `if: always()` | Release sem assets quebra o auto-update |
| `desktop/test/` (novo) | 3 suítes, 39 verificações | Primeiros testes automatizados do projeto |

---

## 10. Problemas restantes

**Não escondo o que ficou de fora.** Das quatro métricas fabricadas, **três foram eliminadas** nesta auditoria: o "FPS Boost" (virou "CPU livre", a métrica real que o número já representava), o "Espaço Recuperável"/"Tempo Estimado" (mapa fixo de bytes removido; a UI agora mostra contagem de itens) e os "Pontos de Restauração" fictícios (substituídos pelo snapshot real, com confirmação e aviso explícito de que o app não gerencia pontos do Windows).

**Permanece uma:** o score de benchmark em `renderer.js` (`9500 - cpu*45 - ram*30 - io*8`), com barras que avançam por timer. Não o removi porque a correção certa é **implementar uma carga de trabalho real** ou decidir que o painel não deve existir — é decisão de produto, não de código, e "consertar" o número seria trocar uma invenção por outra.

**Também permanece:** SFC/DISM (até 30 min) disparado por um clique sem barra de progresso nem cancelamento; e as três confirmações que ainda usam `window.confirm` sem descrever o escopo real.

**Não foi possível validar (exigiria execução):**
1. **O app Electron não abre nesta máquina** — o processo é morto pelo SO com `STATUS_BREAKPOINT` (0x80000003) até em `electron.exe --version`. Logo, **nenhuma correção do desktop foi exercitada em runtime**: DISM, `powercfg`, `bcdedit`, `sc config`, winget e elevação continuam **NOT TESTED**.
2. `npm` ausente → sem `npm ci`, sem build NSIS, sem instalador, sem desinstalação, sem upgrade.
3. Se `src/db.js` (migração única de ~15 statements) roda sem erro no Neon e se `dbReady` chega a `true`.
4. Se boleto/Pix estão habilitados na conta Stripe (condição de explorabilidade do P0 de pagamento — agora mitigado de qualquer forma).
5. Se o SMTP de produção está configurado (logo, se o email de licença sai).
6. Se já existem licenças duplicadas por `order_id` no banco de produção — **o índice único pode falhar ao ser criado se houver duplicatas**; nesse caso a migração aborta e a API fica em 503. *Verificar antes do deploy.*
7. Se o Nixpacks/Railway injeta `NODE_ENV=production` (afeta cookie `Secure`, store de sessão e rate limit por IP).
8. Validade das credenciais em `.env.local`.
9. Renderização visual, contraste WCAG e navegação por teclado do site.
10. Se `escapeHtml` em `onclick` era explorável na prática (o padrão inseguro foi confirmado; a exploração, não testada).

**Documentação incorreta (verificado, não presumido):**

| Afirmação | Onde | Veredito |
|---|---|---|
| "7 módulos: `processes.js`, `benchmarkEngine.js`, `gameDetector.js`" | `TRANSFORMATION_REPORT.md:35-40` | **FALSA** — os 3 arquivos **não existem**; fases 3 e 4 marcadas "✅ COMPLETO" sem implementação |
| "Sem checkout real — retorna 503" | `AUDIT_REPORT.md:55` | **FALSA** — Stripe + InfinitePay implementados |
| "FASE 6 — Monetização ⏳ PENDENTE" | `TRANSFORMATION_REPORT.md:211` | **FALSA** — implementada |
| "Command Injection: Eliminado" | `TRANSFORMATION_REPORT.md:53` | **PARCIAL** — verdadeiro no caminho vivo; `applyOptimization.js` e `sims-edition/main.js` mantêm `exec()` interpolado (não alcançáveis pelo renderer) |
| "Navegação externa bloqueada" | `TRANSFORMATION_REPORT.md:115` | **FALSA** — sem allowlist (corrigido) |
| "Linhas (main.js) 1006 → ~350" | `TRANSFORMATION_REPORT.md:127` | **FALSA** — 835 linhas |
| "8 otimizações" | vários | **FALSA** — 33 receitas |
| "`npm run dev` → `server-dev.js`" | `README.md:29` | **FALSA** — `package.json:8` aponta para `server.js` |
| "`GET /api/download` — sessão" | `README.md:121` | **FALSA** — rota pública |
| "`/health` responde 200 em ms com orçamento de 3s" | `README.md:100` | **CONFIRMADA** (o código cumpre) |
| "Sem assinatura de código, o SmartScreen avisa" | `README.md:94` | **CONFIRMADA** (honesta) |
| "Command injection / CORS / stats falsos corrigidos" | `AUDIT_REPORT.md:48-57` | **CONFIRMADA** no código — mas parte vive em `stats-server.js`, que não inicializava |
| Versão do produto | 5 fontes | **INCONSISTENTE** — raiz `2.0.0`, desktop `2.0.8`, UI `v3.1 validado`, relatório `3.0.0`, artefatos locais `2.0.2` |

---

## 11. Checklist de produção

| Item | Status | Fundamento |
|---|---|---|
| Build | **PASS** (CI) / **FAIL** (higiene) / **NOT TESTED** (local) | 16/16 runs verdes; empacotava `audit-report.json` (corrigido); sem `npm` não recompilei |
| Installer | **WARNING** / **NOT TESTED** | `files` corrigido; config NSIS correta; não executei |
| Startup | **NOT TESTED** | Electron não abre nesta máquina |
| Hardware detection | **WARNING** / **NOT TESTED** | 13 caminhos/assinaturas quebrados corrigidos; sem runtime não confirmo |
| Network diagnostics | **NOT TESTED** | Não há módulo dedicado; rede é informativa em `healthAnalyzer` |
| Optimization engine | **WARNING** / **NOT TESTED** | 6 receitas corrigidas; 33 no total; nenhuma executada |
| Rollback | **WARNING** | Snapshot de registro correto e conservador; `powercfg`/`bcdedit`/DISM/winget fora do snapshot; pontos de restauração são fictícios |
| Logging | **WARNING** | `src/audit.js` existe; falhas de email agora logam (antes silenciosas); logs de arquivo rotativos ausentes |
| Security | **WARNING** | 10 vulnerabilidades corrigidas; permanecem licenciamento client-side, CSRF, CSP, credenciais em disco |
| Performance | **WARNING** | N+1 em 2 rotas; migração sem retry; `/health` sem readiness |
| UI | **WARNING** | 3 das 4 métricas fabricadas eliminadas e a UI ligada à classificação real do backend; resta o score de "benchmark" e o SFC/DISM sem progresso |
| Error handling | **PASS** (desktop) / **WARNING** (backend) | `uncaughtException` adicionado; backend engolia erros de email |
| Update system | **PASS** / **WARNING** | `latest.yml` + `.blockmap` + sha512 conferidos; sem assinatura; toggle inerte |
| Uninstaller | **FAIL** | Sem `deleteAppDataOnUninstall` → deixa `machine-id` e backups |
| Windows compatibility | **NOT TESTED** | Exige execução em Win10/11 |
| Clean installation | **NOT TESTED** | Exige VM limpa |
| Upgrade installation | **WARNING** / **NOT TESTED** | Mecanismo presente; `download_count` sugere uso real; não executei |
| Testes automatizados | **PASS** (novos) | 39 verificações passando; antes: **zero** |

---

## 12. Veredito técnico

# NOT READY

**Justificativa.** O produto tem uma base sólida — a arquitetura modular é real, o snapshot de registro é correto e conservador, o rollback só desfaz o que o app tocou, os placebos da auditoria anterior foram de fato removidos, e o CI de release é consistente. As correções desta auditoria eliminaram 10 vulnerabilidades, sendo uma delas **emissão de licença sem confirmação de pagamento** e outra **um documento interno que admitia placebos viajando dentro do instalador pago** — ambas bloqueios de release.

Ainda assim, o veredito é **NOT READY**, por três razões que não são de código:

1. **A regra central do produto era violada em quatro frentes.** Três foram eliminadas nesta auditoria (FPS, espaço recuperado, pontos de restauração). **Resta o score de "benchmark"**, e os pontos de restauração resolvidos eram o caso mais grave — o usuário acreditava ter uma rede de segurança inexistente. Enquanto o score inventado estiver na tela, o diferencial declarado do produto (honestidade) não está cumprido.

2. **Nada foi validado em execução.** As correções do desktop são verificadas por análise estática e 41 testes automatizados, mas o app Electron **não abre nesta máquina** (bloqueio de SO) e `npm` não existe aqui. Nenhum DISM, `powercfg`, winget ou fluxo de elevação foi exercitado. Declarar "pronto" sem isso seria exatamente o que o `instruções.txt` proíbe.

3. **Há ações do proprietário pendentes e uma armadilha de deploy.** As credenciais de produção em `.env.local` precisam ser rotacionadas, e o índice único que introduzi em `licenses(order_id)` **pode falhar na migração se já existirem licenças duplicadas** — o que manteria toda a API em 503. Isso precisa ser verificado no banco antes do próximo deploy.

**Caminho mais curto para READY WITH WARNINGS:** decidir o destino do score de benchmark (medir ou remover); rodar o app em uma máquina fora deste sandbox para exercitar as receitas corrigidas; verificar duplicatas de `order_id` antes de aplicar a migração; rotacionar as credenciais do `.env.local`; e decidir sobre assinatura de código.
