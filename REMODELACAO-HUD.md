# Remodelação HUD Técnico — Honest Boost

Conceito B aprovado pelo Rodrigo (2026-12-17): HUD cyber/terminal premium,
azul profundo sobre grafite, pacote completo de features + IA gratuita +
botão Desfazer visível. Implementado sobre a cópia com as correções de
segurança; **nada commitado/publicado**.

## 1. Visual (desktop/index.html, styles.css, renderer.js)
- Todas as telas remodeladas: cantos angulares (clip-path), grade fina,
  números em mono tabular, cabeçalhos `// TELA` + código de módulo.
- Sidebar fina de ícones (62px) com tooltip, divisores de grupo,
  conta/licença no rodapé.
- Coluna de telemetria ao vivo à direita (264px, colapsável): CPU/GPU/RAM/
  rede/temp do snapshot real existente, medidores segmentados, sparklines
  e log de eventos (toasts, navegação, histórico). ≤1080px vira faixa
  inferior. Sensor ausente mostra `—`, nunca valor inventado.
- Dashboard assimétrico com score gigante mono e barra segmentada.

## 2. Botão Desfazer
- Fixo na top bar, texto dinâmico `Desfazer: <última alteração>`, contador,
  Ctrl+Z e comando na paleta. Pilha de sessão (HBUndo) com "reverter até
  aqui" no Histórico.
- Registra: aplicar/remover otimização (avulsa e lotes), presets e MSI
  (via perf:undo), troca de DNS, Modo Torneio. Falha no undo mantém a
  entrada na pilha.
- Limpeza NÃO entra (apaga arquivos, sem reversão) — só vai para o log.
- Ponto de restauração automático antes de preset/lote com ≥5 itens
  (throttle 24h, só com admin, falha não bloqueia).

## 3. IA gratuita (backend server.js/src/db.js + ponte no main)
- `POST /api/ai/chat`, `POST /api/ai/diagnose`, `GET /api/ai/status`,
  autenticados pela chave hb_/HB- existente. Fallback Groq
  (`openai/gpt-oss-20b`) → Gemini (`gemini-3.5-flash-lite`) → OpenRouter
  (`openrouter/free`), por variáveis de ambiente.
- Cota diária por licença (`AI_DAILY_LIMIT`, padrão 30, dia UTC), cache de
  diagnóstico (6h), rate limits, system prompt pt-BR. Sem chave configurada:
  503 `ai_not_configured` gracioso.
- No desktop, o main monta o `Authorization: Bearer` com a chave DPAPI —
  a chave nunca chega ao renderer. Painel IA com diagnóstico (snapshot
  resumido, sem dados pessoais; scrub defensivo no main), chat e
  "Explica pra mim" em cada otimização. Respostas sempre escapadas.
- Sync de configurações: `GET/PUT /api/sync/settings` (JSON ≤64KB,
  conflito via baseUpdatedAt) + botões em Configurações.

### Variáveis novas (todas opcionais, ver .env.example)
`GROQ_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `AI_DAILY_LIMIT`,
`AI_PROVIDER_TIMEOUT_MS`. Basta 1 provedor no Render para a IA ligar.

## 4. Features novas (main + UI)
- **Benchmark** CPU/RAM/disco com histórico antes/depois, delta e copiar
  resultado (texto/imagem). Scores são unidades comparáveis entre
  execuções; leitura de disco pode vir do cache do Windows.
- **Auto-Boost por jogo**: watcher existente agora aplica o preset do
  perfil do jogo ao abrir; lista/perfis/liga-desliga na UI.
- **Mapa de disco** (scan limitado, progresso, cancelável), **arquivos
  grandes e duplicados** (só listagem, sem excluir).
- **Saúde do SSD (SMART)** e **driver de GPU** (versão/data/idade + link
  oficial) via PowerShell; campo ausente = "sem leitura", nunca inventado.
- **Rede**: jitter/perda, ranking de DNS medido, aplicar/restaurar DNS
  (admin; desfazer registrado).
- **Limpeza agendada** (desligada por padrão; roda na abertura quando
  vencida, só categorias seguras).
- **Bandeja** com presets/torneio/mini, **Ctrl+Alt+B** para o Boost,
  **janela mini** de telemetria always-on-top (sem FPS).
- **Modo Torneio**: preset máximo + plano de energia + silenciar
  notificações via ToastEnabled (Focus Assist não tem registro estável —
  caminho seguro e reversível, documentado no código).
- RAM standby purge e debloat guiado já existiam e seguem surfacing.

Arquivos novos: `desktop/src/benchmark.js`, `diskMap.js`, `diskHealth.js`,
`netTools.js`, `persist.js`, `desktop/mini.html`. Tabelas novas:
`ai_usage`, `sync_settings` (migrações idempotentes).

## Validações
- `node --check` em todo JS alterado/criado: OK.
- 315 ids no index.html, nenhum duplicado; todo `$('id')` resolve
  (estático ou dinâmico).
- Preload↔main: 0 canais sem handler, 0 handlers sem preload.
- Nenhum segredo em código; `_licenseKey`/`Authorization` ausentes do
  renderer e do preload (grep).
- Smoke tests em Node com stub do Electron: benchmark, scan, duplicados,
  schedule, gates de licença, pilha de desfazer, scrub de contexto IA.

## Pendências honestas (teste no Windows/Render)
- Sem Electron/headless neste ambiente: pintura e cliques ponta a ponta
  precisam de boot no PC (clip-path+sombra, faixa ≤1080px, dropdown).
- SMART/driver/DNS/torneio/powercfg são Windows-only (vários pedem admin);
  caminhos de erro tratados, retornos reais só lá.
- IA/sync exigem backend deployado + 1 chave de provedor no Render; sem
  isso o app mostra "IA não configurada". Confirmar modelo Gemini no
  endpoint OpenAI-compat e `openrouter/free` com max_tokens na 1ª chamada.
- Cota de IA reseta à meia-noite UTC (21h Brasília).
- Pilha de desfazer é de sessão; presets/MSI seguem desfazíveis pela
  lista persistente em Performance após reiniciar.
- Overlay de FPS não foi feito (exigiria PresentMon/binário externo);
  a janela mini mostra telemetria sem FPS, sem inventar número.
