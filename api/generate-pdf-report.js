// api/generate-pdf-report.js
export default async function handler(req, res) {
  const apiKey = req.headers["x-api-key"];
  if (apiKey !== process.env.API_SECRET_KEY) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const { psiData, clientName, siteUrl, email, phone, lang } = req.body;
    const detected = lang || psiData?.lighthouseResult?.configSettings?.locale || "";
    const language = String(detected).toLowerCase().startsWith("en") ? "en" : "es";
    const templateId = language === "en" ? "759745817180799" : "631733937330192";

    if (!psiData || !psiData.lighthouseResult) {
      return res.status(400).json({ error: "Invalid PageSpeed data" });
    }

    const processed = processPageSpeedData(psiData, language);

    const siteName = extractSiteName(siteUrl, language);

    const reportDate = new Date().toLocaleDateString(language === "en" ? "en-US" : "es-MX", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });

    return res.status(200).json({
      success: true,
      language,
      templateId,
      pdfUrl: `https://pdf-api.io/api/templates/${templateId}/pdf`,
      filename: `reporte-${sanitizeFilename(clientName)}-${Date.now()}.pdf`,

      performanceScore: processed.performanceScore,
      seoScore: processed.seoScore,
      accessibilityScore: processed.accessibilityScore,
      bestPracticesScore: processed.bestPracticesScore,
      performanceGrade: processed.performanceGrade,
      agenticBrowsing: processed.agenticBrowsing,

      // Métricas (objeto + array para iterar fácil en el template)
      metrics: processed.metrics,
      speedMetrics: processed.speedMetrics,

      badPoints: processed.badPoints,
      goodPoints: processed.goodPoints,
      infoPoints: processed.infoPoints,

      badPointsCount: processed.badPointsCount,
      goodPointsCount: processed.goodPointsCount,
      infoPointsCount: processed.infoPointsCount,

      client: { name: clientName, email, phone },
      site: { name: siteName, url: siteUrl },

      reportDate,
      timestamp: Date.now(),
    });
  } catch (error) {
    console.error("Error processing data:", error);
    return res.status(500).json({ error: error.message });
  }
}

// --------------------------------------------
// Helpers
// --------------------------------------------
function extractSiteName(url, lang = "es") {
  try {
    const u = new URL(url);
    return u.hostname.replace(/^www\./, "");
  } catch {
    return lang === "en" ? "Website" : "Sitio Web";
  }
}

function sanitizeFilename(name = "") {
  return String(name)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/gi, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase()
    .substring(0, 50);
}

function stripMdLinks(text = "") {
  return String(text).replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
}

function categoryLabel(catKey, lang = "es") {
  const map = {
    performance: "Performance",
    seo: "SEO",
    accessibility: lang === "en" ? "Accessibility" : "Accesibilidad",
    "best-practices": "Best Practices",
  };
  return map[catKey] || (lang === "en" ? "General" : "General");
}

function getScorePercent(cat) {
  if (!cat || typeof cat.score !== "number") return 0;
  return Math.round(cat.score * 100);
}

function performanceGrade(score, lang = "es") {
  const en = lang === "en";
  return score >= 90
    ? (en ? "A - Excellent" : "A - Excelente")
    : score >= 75
    ? (en ? "B - Good" : "B - Bueno")
    : score >= 50
    ? (en ? "C - Needs improvement" : "C - Necesita mejoras")
    : (en ? "D - Prioritize review" : "D - Priorizar revisión");
}

const SPEED_METRICS = [
  { id: "first-contentful-paint", key: "fcp", label: "FCP" },
  { id: "largest-contentful-paint", key: "lcp", label: "LCP" },
  { id: "total-blocking-time", key: "tbt", label: "TBT" },
  { id: "cumulative-layout-shift", key: "cls", label: "CLS" },
  { id: "speed-index", key: "si", label: "Speed Index" },
  { id: "interactive", key: "tti", label: "TTI" },
];

const SPEED_METRIC_IDS = new Set(SPEED_METRICS.map(({ id }) => id));

function classifyAudit(id, audit, { categoryKey, weight }, lang = "es") {
  const en = lang === "en";
  const { scoreDisplayMode: mode, score, details, metricSavings } = audit;
  if (SPEED_METRIC_IDS.has(id) || ["notApplicable", "manual", "error"].includes(mode)) {
    return null;
  }

  if (id === "valid-source-maps") {
    return score === 1
      ? null
      : { bucket: "info", description: en ? "Source maps make debugging easier. Publishing them is optional and depends on the team's policy." : "Los mapas de origen facilitan la depuración. Publicarlos es opcional y depende de la política del equipo." };
  }
  if (mode === "informative") return { bucket: "info" };
  if (typeof score !== "number") return null;
  if (score === 1) return { bucket: "good" };

  if (categoryKey === "performance") {
    const savingsMs = Math.max(
      0,
      details?.overallSavingsMs || 0,
      ...Object.values(metricSavings || {}).filter(Number.isFinite)
    );
    const savingsBytes = details?.overallSavingsBytes || 0;
    if (savingsMs < 100 && savingsBytes < 50_000) return { bucket: "info" };
    return {
      bucket: "bad",
      severity: savingsMs >= 500 ? "high" : "medium",
      savingsMs,
      savingsBytes,
    };
  }

  if (mode === "binary" && score === 0 && weight > 0) {
    if (id === "is-crawlable") {
      return {
        bucket: "bad",
        severity: "high",
        description: en ? "If this URL should appear in search engines, check the indexing block we detected. On a private or staging page it may be intentional." : "Si esta URL debe aparecer en buscadores, verifica el bloqueo de indexación detectado. En una página privada o de pruebas puede ser intencional.",
      };
    }
    return { bucket: "bad", severity: "medium" };
  }
  return { bucket: "info" };
}

function metricStatusFromScore(score0to1) {
  // para métricas (verde/amarillo/rojo)
  if (score0to1 === null || score0to1 === undefined) return "neutral";
  if (score0to1 >= 0.9) return "good";
  if (score0to1 >= 0.5) return "warn";
  return "bad";
}

function buildAuditIndex(lhr) {
  // auditId -> { categoryKey, groupKey }
  const out = {};
  const cats = lhr.categories || {};
  for (const [catKey, cat] of Object.entries(cats)) {
    if (catKey === "agentic-browsing") continue; // se procesa aparte (buildAgenticBrowsing)
    for (const ref of cat.auditRefs || []) {
      if (!out[ref.id] || ref.weight > out[ref.id].weight) {
        out[ref.id] = { categoryKey: catKey, weight: ref.weight || 0 };
      }
    }
  }
  return out;
}

// Categoría "Agentic Browsing" de Lighthouse: no tiene score 0-100, es una fracción de checks aprobados.
function buildAgenticBrowsing(lhr, lang = "es") {
  const cat = lhr?.categories?.["agentic-browsing"];
  if (!cat) return null;
  const en = lang === "en";
  const items = [];
  for (const ref of cat.auditRefs || []) {
    const a = lhr.audits?.[ref.id];
    if (!a) continue;
    const mode = a.scoreDisplayMode;
    if (mode === "notApplicable" || mode === "manual" || mode === "informative" || mode === "error") continue;
    if (typeof a.score !== "number") continue;
    items.push({
      title: a.title || ref.id,
      description: stripMdLinks(a.description || "").trim(),
      passed: a.score >= 0.9,
    });
  }
  const total = items.length;
  const passed = items.filter((i) => i.passed).length;
  if (!total) return null;
  return {
    label: `${passed}/${total}`,
    passed,
    total,
    status: passed === total ? "good" : passed >= total / 2 ? "warn" : "bad",
    summary:
      passed === total
        ? en
          ? "Your site passes all AI-agent readiness checks."
          : "Tu sitio pasa todas las verificaciones de preparación para agentes de IA."
        : en
        ? `Your site passes ${passed} of ${total} AI-agent readiness checks.`
        : `Tu sitio pasa ${passed} de ${total} verificaciones de preparación para agentes de IA.`,
    items,
    failedItems: items.filter((i) => !i.passed),
  };
}

function pickAudit(lhr, id) {
  return lhr?.audits?.[id] || null;
}

function buildSpeedMetrics(lhr) {
  const items = [];
  for (const m of SPEED_METRICS) {
    const a = pickAudit(lhr, m.id);
    if (!a) continue;
    items.push({
      key: m.key,
      label: m.label,
      value: a.displayValue || "N/A",
      // score en Lighthouse para estas métricas existe y sirve para colorear
      status: metricStatusFromScore(typeof a.score === "number" ? a.score : null),
    });
  }
  return items;
}

// --------------------------------------------
// Main processing
// --------------------------------------------
function processPageSpeedData(psiData, lang = "es") {
  const en = lang === "en";
  const lhr = psiData.lighthouseResult;
  const audits = lhr.audits || {};
  const categories = lhr.categories || {};
  const idx = buildAuditIndex(lhr);

  const performanceScore = getScorePercent(categories.performance);
  const seoScore = getScorePercent(categories.seo);
  const accessibilityScore = getScorePercent(categories.accessibility);
  const bestPracticesScore = getScorePercent(categories["best-practices"]);

  const goodPointsAll = [];
  const badPointsAll = [];
  const infoPointsAll = [];

  // Recorremos solo los audits referenciados por categorías (evita ruido)
  for (const [auditId, meta] of Object.entries(idx)) {
    const audit = audits[auditId];
    if (!audit) continue;

    const c = classifyAudit(auditId, audit, meta, lang);
    if (!c) continue;

    const category = categoryLabel(meta.categoryKey, lang);
    const title = audit.title || auditId;
    const description = c.description || stripMdLinks(audit.description || "").trim();
    const displayValue = audit.displayValue || "";

    if (c.bucket === "info") {
      infoPointsAll.push({
        category,
        title,
        description:
          description ||
          (en ? "This item does not directly affect the score, but it provides relevant information." : "Este punto no afecta directamente la puntuación, pero aporta información relevante."),
        displayValue,
        severity: "info",
        emoji: "ℹ️",
      });
      continue;
    }

    if (c.bucket === "good") {
      goodPointsAll.push({
        category,
        title,
        description: description || (en ? "This audit passed." : "Esta auditoría está aprobada."),
        displayValue,
        severity: "pass",
        // emoji opcional (por si luego ya renderiza)
        emoji: "✅",
      });
      continue;
    }

    // bad
    const sev = c.severity;
    badPointsAll.push({
      category,
      title,
      description: description || (en ? "This audit needs attention." : "Esta auditoría requiere atención."),
      displayValue,
      severity: sev,
      savingsMs: c.savingsMs || 0,
      savingsBytes: c.savingsBytes || 0,
      emoji: sev === "critical" ? "🔴" : sev === "high" ? "🟠" : "🟡",
    });
  }

  // Orden: BAD por severidad (y luego alfabético)
  const sevOrder = { critical: 0, high: 1, medium: 2 };
  badPointsAll.sort(
    (a, b) =>
      (sevOrder[a.severity] ?? 9) - (sevOrder[b.severity] ?? 9) ||
      b.savingsMs - a.savingsMs ||
      b.savingsBytes - a.savingsBytes ||
      a.category.localeCompare(b.category) ||
      a.title.localeCompare(b.title)
  );

  goodPointsAll.sort(
    (a, b) =>
      a.category.localeCompare(b.category) || a.title.localeCompare(b.title)
  );

  infoPointsAll.sort(
    (a, b) =>
      a.category.localeCompare(b.category) || a.title.localeCompare(b.title)
  );

  // Recortes para PDF legible (ajústalo)
  const MAX_BAD = 6;
  const MAX_GOOD = 12;
  const MAX_INFO = 10;

  const badPoints = badPointsAll.slice(0, MAX_BAD);
  const goodPoints = goodPointsAll.slice(0, MAX_GOOD);
  const infoPoints = infoPointsAll.slice(0, MAX_INFO);

  // Métricas
  const speedMetrics = buildSpeedMetrics(lhr);
  const metricsObj = speedMetrics.reduce((acc, m) => {
    acc[m.key] = m.value;
    return acc;
  }, {});

  return {
    performanceScore,
    seoScore,
    accessibilityScore,
    bestPracticesScore,
    performanceGrade: performanceGrade(performanceScore, lang),

    agenticBrowsing: buildAgenticBrowsing(lhr, lang),

    metrics: metricsObj,
    speedMetrics,

    badPoints,
    goodPoints,
    infoPoints,

    badPointsCount: badPointsAll.length,
    goodPointsCount: goodPointsAll.length,
    infoPointsCount: infoPointsAll.length,
  };
}
