//
// Real-Time Context Transfer Metrics (zero runtime dependencies, local-first).
//
// Token counts reuse the existing compaction budget estimator (approxTokens =
// ceil(charCount / 4)) because no model tokenizer is bundled. The output is
// therefore explicitly labelled Estimated; it is never presented as exact or
// as API-cost savings. Both original and optimized text use the same
// estimator, with CRLF/CR line endings normalized so Windows and Unix copies
// of the same logical text estimate the same token count.
//
import { approxTokens } from './compaction.mjs';

const ESTIMATION_METHOD = 'ceil(character count / 4) after normalizing CRLF/CR to LF; approxTokens from lib/compaction.mjs; no model tokenizer is bundled (zero-dependency, offline)';

function normalizeLineEndings(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n');
}

function byteLength(text) {
  return Buffer.byteLength(String(text ?? ''), 'utf8');
}

function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round((Number(value) || 0) * factor) / factor;
}

function formatInteger(value) {
  const n = Math.trunc(Number(value) || 0);
  const sign = n < 0 ? '-' : '';
  return sign + String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function formatKb(value) {
  return `${round(value, 1).toFixed(1)} KB`;
}

//
// Measure a context transfer using the same estimated tokenizer for both sides.
// tokensSaved/reductionPercentage may be negative and are never clamped.
//
export function measureContextTransfer({
  originalText = '',
  optimizedText = '',
  label = 'optimized',
  processingTimeMs = 0,
  targetModel = 'model-agnostic'
} = {}) {
  const original = String(originalText ?? '');
  const optimized = String(optimizedText ?? '');
  const originalNormalized = normalizeLineEndings(original);
  const optimizedNormalized = normalizeLineEndings(optimized);
  const originalContextTokens = approxTokens(originalNormalized.length);
  const optimizedContextTokens = approxTokens(optimizedNormalized.length);
  const tokensSaved = originalContextTokens - optimizedContextTokens;
  const reductionPercentage = originalContextTokens === 0
    ? 0
    : round((tokensSaved / originalContextTokens) * 100, 1);
  const originalBytes = byteLength(original);
  const optimizedBytes = byteLength(optimized);
  return {
    transferType: String(label || 'optimized'),
    originalContextTokens,
    optimizedContextTokens,
    tokensSaved,
    // tokensSaved compares text sizes only. Real usage is not observed here.
    measuredTokensSaved: null,
    reductionPercentage,
    originalContextSizeKb: round(originalBytes / 1024, 2),
    optimizedContextSizeKb: round(optimizedBytes / 1024, 2),
    processingTimeMs: round(Math.max(0, Number(processingTimeMs) || 0), 2),
    tokenizer: 'approxTokens (ceil(chars / 4), CRLF normalized)',
    targetModel: String(targetModel || 'model-agnostic'),
    measurementType: 'Estimated',
    measurementMethod: ESTIMATION_METHOD
  };
}

//
// Measure a project context transfer: original = the full stored project
// context serialized as pretty JSON; optimized = the exact text being handed
// off/compacted/checkpointed. processingTimeMs is measured by the caller around
// the actual optimization/formatting work.
//
export function measureProjectTransfer({
  project,
  optimizedText,
  label = 'handoff',
  processingTimeMs = 0,
  targetModel = 'model-agnostic'
} = {}) {
  const originalText = JSON.stringify(project ?? {}, null, 2);
  return measureContextTransfer({
    originalText,
    optimizedText,
    label,
    processingTimeMs,
    targetModel
  });
}

// Single human-readable line shown by CLI (all required metrics included).
export function formatContextMetricsLine(metrics, label = null) {
  const m = metrics || {};
  const orig = formatInteger(m.originalContextTokens);
  const opt = formatInteger(m.optimizedContextTokens);
  const saved = formatInteger(m.tokensSaved);
  const pct = Number(m.reductionPercentage) || 0;
  const pctLabel = pct > 0
    ? `${Math.abs(pct)}% reduction`
    : pct < 0
      ? `${Math.abs(pct)}% increase`
      : '0% reduction';
  const measurementType = m.measurementType || 'Estimated';
  const savedLabel = String(measurementType).toLowerCase() === 'estimated' ? 'Estimated size reduction' : 'Size reduction';
  const savedSuffix = Number(m.tokensSaved) < 0 ? ' (context grew)' : '';
  const transferLabel = label || m.transferType || 'optimized';
  return `Context: ~${orig} tokens → ${transferLabel} ~${opt} tokens (${pctLabel}) | ${savedLabel}: ~${saved} tokens${savedSuffix} (not measured token savings) | Size: ${formatKb(m.originalContextSizeKb)} → ${formatKb(m.optimizedContextSizeKb)} | Time: ${round(m.processingTimeMs, 2)} ms | ${measurementType} | Tokenizer: ${m.tokenizer || 'approxTokens'} | Target model: ${m.targetModel || 'model-agnostic'}`;
}

// Merge metrics as nested/top-level JSON fields plus a human-readable summary for MCP/HTTP clients.
export function withContextMetrics(result, metrics) {
  return {
    ...(result || {}),
    ...metrics,
    contextMetrics: metrics,
    metricsSummary: formatContextMetricsLine(metrics, metrics?.transferType)
  };
}
