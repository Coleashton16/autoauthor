import admin from "firebase-admin";

const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});
const db = admin.firestore();

const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;
const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";

const DEFAULT_CONFIG = {
  conceptModel: "upstage/solar-pro4",
  architectModel: "upstage/solar-pro4",
  writerModel: "upstage/solar-pro4",
  editorModel: "upstage/solar-pro4",
  summarizerModel: "upstage/solar-pro4",
  coverModel: "openai/gpt-4o-mini",
  humanizerModel: "tencent/hy4.1-flash",
  minChapters: 6,
  maxChapters: 32,
  wordsPerChapter: 1250,
  enableEditor: true,
  enableHumanizer: false,
  enableCoverDesigner: true
};

async function callOpenRouter({
  model,
  systemPrompt,
  userPrompt,
  jsonMode = false,
  maxTokens = 8192,
  temperature = 0.7,
  timeoutMs = 180000
}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const body = {
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt }
        ],
        max_tokens: maxTokens,
        temperature
      };
      if (jsonMode) body.response_format = { type: "json_object" };

      const res = await fetch(OPENROUTER_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${OPENROUTER_API_KEY}`,
          "HTTP-Referer": "https://agentpress.studio",
          "X-Title": "AgentPress AutoEngine"
        },
        body: JSON.stringify(body),
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      if (!res.ok) {
        const err = await res.text();
        if (res.status === 400 && jsonMode && attempt < 2) {
          jsonMode = false;
          await new Promise((r) => setTimeout(r, 1500));
          continue;
        }
        if ((res.status === 429 || res.status >= 500) && attempt < 2) {
          await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
          continue;
        }
        throw new Error(`OpenRouter ${res.status}: ${err.slice(0, 220)}`);
      }

      const data = await res.json();
      const content = data.choices?.[0]?.message?.content?.trim();
      if (!content) throw new Error(`Empty completion from OpenRouter (${model})`);
      return content;
    } catch (e) {
      clearTimeout(timeoutId);
      if (attempt === 2) throw e;
      await new Promise((r) => setTimeout(r, 2500));
    }
  }
}

function parseJsonLoose(raw) {
  const cleaned = String(raw || "")
    .replace(/```json\s*/gi, "")
    .replace(/```\s*/g, "")
    .trim();
  const s = cleaned.indexOf("{");
  const e = cleaned.lastIndexOf("}");
  if (s === -1 || e === -1) throw new Error("No JSON object found in model response.");
  return JSON.parse(cleaned.slice(s, e + 1));
}

function escapeXml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function stripEmDashes(text) {
  return String(text || "")
    .replace(/[ \t]*--[ \t]*/g, ", ")
    .replace(/[ \t]*—[ \t]*/g, ", ")
    .replace(/[ \t]*–[ \t]*/g, ", ")
    .replace(/,\s*,/g, ", ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

function buildCoverSvg(book, design = {}) {
  const palette = design.palette || {};
  const hex = (v, d) => (/^#[0-9a-fA-F]{6}$/.test(v || "") ? v : d);
  const bg = hex(palette.background, "#1f232b");
  const accent = hex(palette.accent, "#c4b79b");
  const secondary = hex(palette.secondary, "#2e3836");
  const fg = hex(palette.text, "#f5f2eb");
  const typo =
    design.typography === "sans"
      ? "Inter,Helvetica,sans-serif"
      : design.typography === "mono"
      ? "'JetBrains Mono',monospace"
      : "Georgia,serif";

  const words = (book.title || "Untitled Volume").split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = "";
  for (const w of words) {
    if ((cur + " " + w).trim().length > 16 && cur) {
      lines.push(cur);
      cur = w;
    } else {
      cur = (cur + " " + w).trim();
    }
  }
  if (cur) lines.push(cur);
  const shown = lines.slice(0, 4);
  const longest = Math.max(...shown.map((l) => l.length), 1);
  const titleSize = longest > 16 ? 30 : longest > 11 ? 36 : 44;
  const titleGap = titleSize + 12;
  const titleY = 520;
  const titleText = shown
    .map(
      (l, i) =>
        `<text x="300" y="${titleY + i * titleGap}" text-anchor="middle" font-family="${typo}" font-weight="600" font-size="${titleSize}" fill="${fg}">${escapeXml(l)}</text>`
    )
    .join("");
  const tagline = design.tagline
    ? `<text x="300" y="${titleY + shown.length * titleGap + 36}" text-anchor="middle" font-family="${typo}" font-style="italic" font-size="19" fill="${accent}">${escapeXml(String(design.tagline).slice(0, 80))}</text>`
    : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 600 900" preserveAspectRatio="xMidYMid slice" role="img" aria-label="${escapeXml(book.title)}"><defs><linearGradient id="cg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${bg}"/><stop offset="1" stop-color="${secondary}"/></linearGradient></defs><rect width="600" height="900" fill="url(#cg)"/><rect x="22" y="22" width="556" height="856" fill="none" stroke="${accent}" stroke-width="1.5" opacity="0.75"/><rect x="32" y="32" width="536" height="836" fill="none" stroke="${accent}" stroke-width="0.75" opacity="0.45"/><circle cx="300" cy="300" r="82" fill="none" stroke="${accent}" stroke-width="2"/><circle cx="300" cy="300" r="56" fill="none" stroke="${fg}" stroke-width="1.5" opacity="0.8"/><path d="M300 262 L338 300 L300 338 L262 300 Z" fill="${accent}"/><circle cx="300" cy="300" r="10" fill="${bg}"/><line x1="240" y1="${titleY - 52}" x2="360" y2="${titleY - 52}" stroke="${accent}" stroke-width="1.5"/>${titleText}${tagline}<text x="300" y="812" text-anchor="middle" font-family="${typo}" font-size="15" letter-spacing="3" fill="${accent}">${escapeXml((book.genre || "Fiction").toUpperCase())}</text><text x="300" y="842" text-anchor="middle" font-family="${typo}" font-size="11" letter-spacing="2" fill="${fg}" opacity="0.65">AGENTPRESS STUDIO</text></svg>`;
}

async function main() {
  // 1. Load optional overrides from Firestore (settings/engine)
  const settingsSnap = await db.doc("settings/engine").get();
  const cfg = { ...DEFAULT_CONFIG, ...(settingsSnap.exists ? settingsSnap.data() : {}) };

  // 2. Read recent marketplace catalog so the new book is unique
  const recentSnap = await db
    .collection("marketplace")
    .orderBy("createdAt", "desc")
    .limit(30)
    .get();

  const existingCatalog = recentSnap.docs
    .map((d) => {
      const b = d.data();
      return `- "${b.title}" (${b.genre}): ${(b.premise || "").slice(0, 120)}`;
    })
    .join("\n");

  // 3. Concept Engine: invent an original book and choose its ideal chapter count
  console.log("1/5 Generating unique book concept & choosing length...");
  const conceptRaw = await callOpenRouter({
    model: cfg.conceptModel,
    jsonMode: true,
    maxTokens: 1500,
    temperature: 0.85,
    systemPrompt:
      "You are a bestselling fiction commissioning editor. Invent a fresh, gripping, genuinely readable novel concept. Avoid clichés and avoid repeating any themes, settings, or plots from the existing catalog. Output ONLY valid JSON.",
    userPrompt: `EXISTING MARKETPLACE CATALOG (DO NOT REPEAT THESE):
${existingCatalog || "(Empty — this is the first book)"}

Invent ONE completely distinct, enjoyable, commercial book. Return strict JSON:
{
  "title": "Compelling Title",
  "genre": "Genre (rotate across Mystery, Sci-Fi, Thriller, Literary, Fantasy, Historical, Romance, Horror, etc.)",
  "premise": "3-4 sentence hook with protagonist, setting, inciting incident, and high stakes.",
  "tone": "Readable, immersive prose style",
  "chapterCount": <integer between ${cfg.minChapters} and ${cfg.maxChapters} — choose the length this specific story naturally needs: shorter (6-12) for tight novellas/thrillers, medium (13-22) for standard novels, longer (23-32) for epic/multi-POV stories>
}`
  });

  const concept = parseJsonLoose(conceptRaw);
  const targetChapterCount = Math.max(
    cfg.minChapters,
    Math.min(cfg.maxChapters, Math.round(Number(concept.chapterCount) || 12))
  );
  const targetWordsPerChapter = cfg.wordsPerChapter || 1250;
  const totalWords = targetChapterCount * targetWordsPerChapter;
  const targetPages = Math.round(totalWords / 250);

  console.log(
    `Concept chosen: "${concept.title}" (${concept.genre}) — ${targetChapterCount} chapters (~${totalWords.toLocaleString()} words / ~${targetPages} pages)`
  );

  // 4. Architect: World Bible & Chapter Outline
  console.log("2/5 Designing outline & world bible...");
  const outlineRaw = await callOpenRouter({
    model: cfg.architectModel,
    jsonMode: true,
    maxTokens: 8192,
    temperature: 0.6,
    systemPrompt:
      "You are a master story architect. Plan a complete arc with a satisfying full resolution in the final chapter. Output ONLY valid JSON with no commentary.",
    userPrompt: `Plan "${concept.title}" (${concept.genre}).
Tone: ${concept.tone}
Premise: ${concept.premise}
Chapters: ${targetChapterCount} (~${targetWordsPerChapter} words each).

Return strict JSON:
{
  "worldBible": {
    "setting": "concise setting",
    "rules": ["2-3 core stakes/rules"],
    "characters": [{"name": "Name", "role": "Role", "traits": "Traits"}],
    "locations": ["3-5 locations"]
  },
  "outline": [
    {"chapterNumber": 1, "title": "Chapter Title", "beats": ["Beat 1", "Beat 2", "Beat 3"]}
  ]
}
Include exactly ${targetChapterCount} chapters, making sure the final chapter ties up all main threads with a full resolution.`
  });

  const plan = parseJsonLoose(outlineRaw);
  const chaptersPlan = (plan.outline || []).slice(0, cfg.maxChapters);
  if (!chaptersPlan.length) throw new Error("Architect returned an empty outline.");

  const bookId = `book_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const bookRef = db.collection("marketplace").doc(bookId);

  await bookRef.set({
    title: concept.title,
    genre: concept.genre,
    premise: concept.premise,
    tone: concept.tone,
    targetPages,
    targetChapterCount: chaptersPlan.length,
    targetWordsPerChapter,
    worldBible: plan.worldBible || {},
    outline: chaptersPlan,
    rollingSummary: "",
    status: "writing",
    published: false,
    isPublished: false,
    autoGenerated: true,
    createdAt: Date.now(),
    updatedAt: Date.now()
  });

  // 5. Write -> Edit -> (Optional Humanize) -> Summarize loop
  let rollingSummary = "";
  let prevTail = "";
  let totalWordCount = 0;

  for (let i = 0; i < chaptersPlan.length; i++) {
    const chPlan = chaptersPlan[i];
    const num = chPlan.chapterNumber || i + 1;
    console.log(`3/5 Writing Chapter ${num}/${chaptersPlan.length}: ${chPlan.title}...`);

    const beats = (chPlan.beats || []).map((b, idx) => `${idx + 1}. ${b}`).join("\n");
    const isFinalChapter = i === chaptersPlan.length - 1;
    let prose = await callOpenRouter({
      model: cfg.writerModel,
      maxTokens: Math.max(6000, targetWordsPerChapter * 3),
      temperature: 0.8,
      systemPrompt:
        "You are an acclaimed novelist. Write vivid, natural, page-turning prose. Never rush scenes, never use AI clichés, never use em dashes. Output ONLY the chapter prose.",
      userPrompt: `Chapter ${num}: "${chPlan.title}" of "${concept.title}".
Genre: ${concept.genre} | Tone: ${concept.tone} | Target: ~${targetWordsPerChapter} words.
${isFinalChapter ? "FINAL CHAPTER: Resolve all main plot threads and give the story a complete, satisfying ending.\n" : ""}WORLD BIBLE: ${JSON.stringify(plan.worldBible || {})}
STORY SO FAR: ${rollingSummary || "Opening chapter."}
PREVIOUS ENDING: ${prevTail || "Start of book."}
SCENE BEATS:\n${beats}`
    });

    if (cfg.enableEditor) {
      prose = await callOpenRouter({
        model: cfg.editorModel,
        maxTokens: Math.max(6000, targetWordsPerChapter * 3),
        temperature: 0.3,
        systemPrompt:
          "You are a ruthless line editor. Remove clichés, tighten pacing, fix continuity, and ensure smooth readability without shortening the chapter. No em dashes. Output ONLY the edited prose.",
        userPrompt: `Edit Chapter ${num}: "${chPlan.title}". Tone: ${concept.tone}.\n\n${prose}`
      });
    }

    if (cfg.enableHumanizer) {
      prose = await callOpenRouter({
        model: cfg.humanizerModel,
        maxTokens: Math.max(6000, targetWordsPerChapter * 3),
        temperature: 0.75,
        systemPrompt:
          "You are a human novelist doing a final human pass. Vary sentence rhythm, use natural dialogue and sensory detail, and NEVER use em dashes, en dashes, or double hyphens. Output ONLY the revised chapter prose.",
        userPrompt: `Humanize Chapter ${num}: "${chPlan.title}".\n\n${prose}`
      });
    }

    prose = stripEmDashes(prose);
    const words = prose.trim().split(/\s+/).filter(Boolean).length;
    totalWordCount += words;
    prevTail = prose.trim().split(/\s+/).slice(-300).join(" ");

    const sumRaw = await callOpenRouter({
      model: cfg.summarizerModel,
      jsonMode: true,
      maxTokens: 1500,
      temperature: 0.3,
      systemPrompt: "You are a continuity archivist. Output ONLY valid JSON.",
      userPrompt: `Summarize Chapter ${num}: "${chPlan.title}".
PREVIOUS SUMMARY: ${rollingSummary || "None"}
CHAPTER:\n${prose}
Return JSON: {"chapterSummary": "120 words", "updatedRollingSummary": "1 paragraph"}`
    });
    const sumData = parseJsonLoose(sumRaw);
    rollingSummary = sumData.updatedRollingSummary || rollingSummary;

    await bookRef.collection("chapters").doc(String(num)).set({
      chapterNumber: num,
      title: chPlan.title,
      finalContent: prose,
      summary: sumData.chapterSummary || "",
      wordCount: words,
      createdAt: Date.now()
    });
  }

  // 6. Optional Cover Design
  let coverDesign = null;
  let coverSvg = "";
  if (cfg.enableCoverDesigner) {
    console.log("4/5 Designing book cover...");
    try {
      const coverRaw = await callOpenRouter({
        model: cfg.coverModel,
        jsonMode: true,
        maxTokens: 1000,
        temperature: 0.7,
        systemPrompt:
          "You are a bestselling book cover designer. Return ONLY valid JSON with palette {background, accent, secondary, text as #rrggbb}, tagline (under 8 words), and typography (serif|sans|mono).",
        userPrompt: `Design a cover for "${concept.title}" (${concept.genre}). Tone: ${concept.tone}. Premise: ${concept.premise}`
      });
      coverDesign = parseJsonLoose(coverRaw);
      coverSvg = buildCoverSvg(concept, coverDesign);
    } catch (coverErr) {
      console.warn("Cover design skipped:", coverErr.message);
    }
  }

  // 7. Publish to Marketplace
  console.log("5/5 Publishing to marketplace...");
  const finalUpdate = {
    rollingSummary,
    totalWords: totalWordCount,
    status: "completed",
    published: true,
    isPublished: true,
    publishedAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedAt: Date.now()
  };
  if (coverSvg) {
    finalUpdate.coverDesign = coverDesign;
    finalUpdate.coverSvg = coverSvg;
  }
  await bookRef.update(finalUpdate);

  console.log(
    `Done! "${concept.title}" published (${chaptersPlan.length} chapters, ${totalWordCount.toLocaleString()} words).`
  );
}

main().catch((err) => {
  console.error("Engine failed:", err);
  process.exit(1);
});
