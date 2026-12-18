<div align="center">

<img src="public/logo.svg" alt="Honest Boost" width="120" />

# Honest Boost

### Seu Windows. Sem freio.

Otimizador de Windows com interface cinematográfica, otimizações validadas
para o Windows em português e um botão **Desfazer** sempre visível.

[![Versão](https://img.shields.io/badge/vers%C3%A3o-2.2.0-2563EB)](#releases-e-atualiza%C3%A7%C3%A3o-autom%C3%A1tica)
[![Plataforma](https://img.shields.io/badge/plataforma-Windows-2563EB)](#o-que-%C3%A9)
[![Licença](https://img.shields.io/badge/licen%C3%A7a-vital%C3%ADcia%20(pagamento%20%C3%BAnico)-2563EB)](#planos)

**[Site oficial](https://honest-boost.onrender.com)** · [Planos](https://honest-boost.onrender.com/planos.html) · [Suporte](mailto:contatohonestboost@gmail.com)

</div>

---

## O que é

O **Honest Boost** é um otimizador de Windows formado por duas partes que
trabalham juntas:

- **Aplicativo desktop** (Electron) — onde as otimizações acontecem: presets,
  limpeza, monitor de sistema, gerenciador de serviços, assistente de IA e
  muito mais, numa interface escura de palco cinematográfico.
- **Site + backend** (Express + PostgreSQL, hospedado no Render) — landing,
  planos, checkout via **Pix** (InfinitePay) ou **cartão** (Stripe), contas,
  dashboard do cliente e a plataforma de licenças.

A compra gera uma licença vitalícia `HB-…` que **ativa direto no app**, sem
precisar criar conta. Quem preferir pode criar conta com o e-mail da compra e
gerenciar dispositivos e chaves `hb_…` pelo dashboard.

## Planos

Pagamento **único**, sem mensalidade e sem período de teste:

| Plano | Preço | PCs | Ideal para |
|---|---|---|---|
| **Básico** | R$ 47 | 1 | Quem joga e trabalha num PC só |
| **Pro** | R$ 97 (vitalício) | até 3 | Quem tem mais de uma máquina |

Preços e recursos vivem em `src/products.js` — fonte única lida pelo site,
pelo checkout e pelo backend.

## Recursos

### Otimização de verdade, reversível

- **33 otimizações validadas e corrigidas para o Windows pt-BR** — cada
  receita foi conferida (registro, serviços, comandos, reversão e detecção de
  estado) contra a saída localizada do Windows, não só a em inglês.
- **Desfazer visível e encadeado** — toda alteração entra numa pilha de
  reversão (com `Ctrl+Z` e "reverter até aqui"). Nada é caminho sem volta.
- **Presets, Auto-Boost por jogo e Modo Torneio** — perfis que aplicam quando
  o jogo abre e restauram quando ele fecha.
- **Benchmark antes/depois** — meça o efeito no seu PC em vez de acreditar em
  promessa.

### Limpeza e memória

- **Limpeza completa** — 32 itens em 4 grupos, mapa de disco, arquivos grandes
  e duplicados, limpeza agendada.
- **Aba de RAM medida** — uso, standby cache e commit reais; liberar standby,
  trim de processos ociosos, clipboard e Lixeira, sempre com o resultado em
  MB medido antes/depois.

### Controle do sistema

- **Gerenciador de serviços** — listar, buscar, iniciar/parar/reiniciar e
  mudar o tipo de inicialização, com **37 serviços críticos do Windows
  protegidos** por blocklist e tudo entrando no Desfazer.
- **Monitor e telemetria ao vivo** — CPU, GPU, RAM, processos, inicialização
  e saúde do SSD (SMART).
- **Internet** — radar de ping, jitter/perda e ranking de DNS com troca e
  restauração.
- **Segurança e restauração** — Defender, reparo do sistema, debloat, snapshot
  de registro e ponto de restauração do Windows.
- **Controle de mídia local** — card "Tocando agora" via sessão de mídia do
  Windows (Spotify, YouTube e outros players), sem login, com atalho global
  e pausa automática em jogo (opcional).

### Inteligência e conta

- **Assistente de IA** — diagnóstico do sistema e chat dentro do app. A IA roda
  por um **proxy no backend** autenticado pela licença: a chave do provedor
  **nunca vai dentro do aplicativo**, e há cota diária por licença com
  fallback entre provedores.
- **Sincronização de configurações** na conta, entre os PCs da licença.
- **Atualização automática** via GitHub Releases (`electron-updater`).

## Honestidade como recurso

O nome é o compromisso:

- **Sem promessa de FPS garantido.** O ganho depende do hardware e do jogo; o
  benchmark antes/depois existe para você medir no seu PC.
- **Números reais ou nada.** Sensor ausente mostra `—`, nunca uma estimativa
  disfarçada de medição.
- **Reversível por padrão.** Otimização que não pode ser desfeita não entra no
  catálogo.

## Estrutura do repositório

```
server.js            # API + site (produção)
server-dev.js        # espelho para dev local (SQLite)
src/                 # db, keys, products, infinitepay, audit, middleware
public/              # site estático (18 páginas) + js/
desktop/             # app Electron (main, preload, renderer, src/)
desktop/src/         # motor: catálogo, otimizações, RAM, serviços, mídia…
desktop/dist/        # saída do instalador NSIS (ignorado no git)
```

**Stack:** Node.js · Express · PostgreSQL (Neon) · Electron ·
electron-builder (NSIS) · Stripe · InfinitePay · Render.

## Como rodar localmente

### Site + backend

```bash
npm install
npm start
```

Abra `http://localhost:3000`. O schema do Postgres é criado sozinho no boot
(`initSchema` + migrações `IF NOT EXISTS`); sem `DATABASE_URL`, as rotas de
dados retornam `database_not_ready`, mas o site estático e o `/health`
funcionam.

Copie `.env.example` para `.env` e preencha **sem commitar valores reais**.
As variáveis principais:

| Variável | Uso |
|---|---|
| `DATABASE_URL` | PostgreSQL (Neon em produção) |
| `SESSION_SECRET` | Sessões web (obrigatória em produção) |
| `PUBLIC_BASE_URL` | URLs de retorno do checkout e dos e-mails |
| `STRIPE_SECRET` / `PAYMENT_WEBHOOK_SECRET` | Cartão (checkout + webhook) |
| `INFINITEPAY_HANDLE` | Pix (checkout + webhook) |
| `ADMIN_USER` / `ADMIN_PASS` | Admin criado/atualizado no boot |
| `SMTP_HOST/PORT/USER/PASS/FROM` | E-mails de verificação, licença e recuperação |
| `NVIDIA_API_KEY` / `GROQ_API_KEY` | IA (opcionais; sem chave, a IA responde "não configurada") |
| `VT_API_KEY` + `INSTALLER_SHA256` | Laudo VirusTotal na página de download |

### Aplicativo desktop

```bash
cd desktop
npm install
npm start            # janela Electron em modo dev
npm.cmd run build:win  # instalador NSIS em dist/ (npm.cmd no PowerShell)
```

Sem licença válida o app abre em **modo de visualização**: leitura livre,
escrita exige ativação. Otimizações que precisam de administrador pedem
elevação explicitamente.

## Releases e atualização automática

1. Suba `version` em `desktop/package.json`.
2. Gere o instalador (`npm.cmd run build:win`).
3. Publique a Release no GitHub com o `.exe`, o `.blockmap` e o
   **`latest.yml`** — é ele que o `electron-updater` lê para detectar a nova
   versão. Release sem assets ou marcada como draft/prerelease quebra o
   auto-update.
4. Atualize `INSTALLER_SHA256` no Render com o hash do novo instalador.

Sem assinatura de código, o SmartScreen pode avisar na primeira instalação
até o binário ganhar reputação.

## Segurança

- **Verificação de e-mail** antes de herdar licença ou gerar chaves; contas
  antigas são grandfathered.
- **Chave cifrada no PC** via DPAPI (`safeStorage`) — nunca em texto puro e
  nunca exibida na tela.
- **Licença imposta no processo principal** do Electron, com graça offline
  limitada; vagas de máquina transacionais com `machineId` obrigatório.
- **Webhooks idempotentes** e revogação em reembolso/disputa.
- **Admin só quando necessário**: o app pede elevação para o que exige e
  confirma antes de qualquer ação destrutiva.

## Suporte

- **Site:** https://honest-boost.onrender.com
- **E-mail:** contatohonestboost@gmail.com

## Licença

Produto comercial. © Honest Boost — **todos os direitos reservados**.
O código é disponibilizado neste repositório apenas para transparência;
uso, cópia, modificação ou redistribuição sem autorização expressa do
autor são proibidos. A licença de uso do aplicativo é a adquirida nos
planos acima.
