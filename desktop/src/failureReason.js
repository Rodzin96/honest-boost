'use strict';
/**
 * desktop/src/failureReason.js — Traduz a falha de uma receita para um
 * motivo curto e amigável em pt-BR.
 *
 * Antes, quando 1 de 10 otimizações falhava, nenhum lugar mostrava qual
 * nem por quê: o erro cru (quando existia) era descartado no caminho
 * motor → toast/histórico/IA. Este módulo garante que TODA falha saia
 * do motor com um motivo legível: padrões conhecidos do Windows viram
 * explicação + próximo passo; o resto é o erro cru resumido (1ª linha,
 * sem stack, truncado) — nunca vazio.
 */

const MAX_REASON = 240;

/** Erro cru resumido: primeira linha útil, sem stack, sem prefixos. */
function summarizeRaw(raw) {
  let text = raw == null ? '' : String(raw);
  text = text.replace(/^\s*(Error|Erro)\s*:\s*/i, '');
  text = text.replace(/^\s*Falha ao aplicar\s*:\s*/i, '');
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    // Linhas de stack trace ("at fn (file:1:2)") nunca vão pra tela.
    .filter((l) => !/^at\s+.+\(.+:\d+:\d+\)$/.test(l));
  let line = lines[0] || '';
  if (line.length > MAX_REASON) line = `${line.slice(0, MAX_REASON - 1).trimEnd()}…`;
  return line;
}

const RULES = [
  {
    test: /access is denied|acesso negado|0x80070005|\bEACCES\b|\bEPERM\b|requires elevation|requer eleva|privileges? (are )?required|requested operation requires elevation/i,
    reason: 'O Windows negou a alteração por falta de permissão — abra o Honest Boost como administrador e tente de novo.',
  },
  {
    test: /\b1060\b|service does not exist|serviço especificado não existe|serviço.*não (existe|foi encontrado)|cannot find any service|no service found|get-service.*not found/i,
    reason: 'O serviço do Windows relacionado não existe neste PC (pode já ter sido removido ou não faz parte desta edição do Windows).',
  },
  {
    test: /winget.*(not recognized|não é reconhecido|not found|não foi encontrado|ausente|missing)|'winget'|"winget"/i,
    reason: 'O winget (instalador de apps do Windows) não está disponível neste PC — instale o “Instalador de Aplicativo” na Microsoft Store e tente de novo.',
  },
  {
    test: /timeout|timed out|tempo (limite|esgotado)|\bETIMEDOUT\b|operation aborted/i,
    reason: 'Demorou demais e foi interrompida (timeout). Tente de novo — se repetir, reinicie o PC antes.',
  },
  {
    test: /\bEBUSY\b|being used by another process|em uso por outro|arquivo.*em uso|resource busy/i,
    reason: 'Um arquivo ou recurso estava em uso por outro programa. Feche os programas abertos e tente de novo.',
  },
  {
    test: /registry|registro do windows|\bHKLM\b|\bHKCU\b|\bHKEY_|reg\.exe|chave de registro/i,
    reason: 'O Windows recusou a alteração no registro (chave protegida ou política da máquina). Tentar como administrador pode resolver.',
  },
  {
    test: /\bENOENT\b|not recognized as an internal|não é reconhecido como um comando|command not found|no such file/i,
    reason: 'Um componente necessário não foi encontrado neste PC, então esta otimização não pôde ser aplicada.',
  },
  {
    test: /powershell.*(not found|não foi encontrado|blocked|bloqueado)|execution of scripts is disabled|execução de scripts.*desabilitad/i,
    reason: 'O PowerShell está bloqueado ou indisponível neste PC, e esta otimização depende dele.',
  },
];

/**
 * Motivo amigável de uma falha. `flags` são os marcadores do motor
 * ({admin, skipped, safeBlocked, cancelled, manual}).
 */
function friendlyReason(raw, flags = {}) {
  if (flags.cancelled) return 'Cancelado pelo usuário antes de aplicar.';
  if (flags.admin) return 'Requer administrador — abra o Honest Boost como administrador e tente de novo.';
  if (flags.safeBlocked) return 'Bloqueada pelo Modo Seguro (risco médio). Desative o Modo Seguro para aplicar.';
  if (flags.manual) return summarizeRaw(raw) || 'É um guia/ferramenta externa — aplique manualmente.';
  if (flags.skipped) return summarizeRaw(raw) || 'Não aplicável a este hardware/sistema.';
  const text = raw == null ? '' : String(raw);
  for (const rule of RULES) {
    if (rule.test.test(text)) return rule.reason;
  }
  // Mensagem da própria receita (já em pt-BR) ou erro cru resumido.
  return summarizeRaw(text) || 'O Windows recusou a alteração sem informar o motivo.';
}

module.exports = { friendlyReason, summarizeRaw };
