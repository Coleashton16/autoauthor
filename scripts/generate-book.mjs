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
  targetPages: 30,
  enableEditor: true,
  enableCoverDesigner: true
};
async function callOpenRouter({ model, systemPrompt, userPrompt, jsonMode = false, maxTokens = 8192 }) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const body = {
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt }
        ],
        max_tokens: maxTokens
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
        body: JSON.stringify(body)
      });

      if (!res.ok) {
        const err = await res.text();
        if ((res.status === 429 || res.status >= 500) && attempt < 2) {
          await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
          continue;
        }
        throw new Error(`OpenRouter ${res.status}: ${err.slice(0, 200)}`);
      }

      const data = await res.json();
      const content = data.choices?.[0]?.message?.content?.trim();
      if (!content) throw new Error("Empty completion from OpenRouter");
      return content;
    } catch (e) {
      if (attempt === 2) throw e;
      await new Promise((r) => setTimeout(r, 2500));
    }
  }
}

function parseJsonLoose(raw) {
  const cleaned = raw.replace(/```json\s*/gi, "").replace(/```\s*/g, "").trim();
  const s = cleaned.indexOf("{");
  const e = cleaned.lastIndexOf("}");
  return JSON.parse(cleaned.slice(s, e + 1));
}

async function main() {
  const settingsSnap = await db.doc("settings/engine").get();
  const cfg = { ...DEFAULT_CONFIG, ...(settingsSnap.exists ? settingsSnap.data() : {}) };

  const recentSnap = await db.collection("marketplace")
    .orderBy("createdAt", "desc")
    .limit(30)
    .get();

  const existingCatalog = recentSnap.docs.map((d) => {
    const b = d.data();
    return `- "${b.title}" (${b.genre}): ${b.premise?.slice(0, 120)}`;
  }).join("\n");

  console.log("1/5 Generating unique book concept...");
  const conceptRaw = await callOpenRouter({
    model: cfg.conceptModel,
    jsonMode: true,
    maxTokens: 1500,
    systemPrompt: "You are a bestselling fiction commissioning editor. Invent a fresh, gripping, genuinely readable novel concept. Avoid clichés and avoid repeating any themes, settings, or plots from the existing catalog. Output ONLY valid JSON.",
    userPrompt: `EXISTING MARKETPLACE CATALOG (DO NOT REPEAT THESE):
${existingCatalog || "(Empty — this is the first book)"}

Invent ONE completely distinct, enjoyable, commercial book. Return strict JSON:
{
  "title": "Compelling Title",
  "genre": "Genre (rotate across Mystery, Sci-Fi, Thriller, Literary, Fantasy, Historical, Romance, Horror, etc.)",
  "premise": "3-4 sentence hook with protagonist, setting, inciting incident, and high stakes.",
  "tone": "Readable, immersive prose style",
  "targetPages": ${cfg.targetPages}
}`
  });
  const concept = parseJsonLoose(conceptRaw);
  const totalWords = (concept.targetPages || cfg.targetPages) * 250;
  const targetChapterCount = Math.max(4, Math.min(40, Math.round(totalWords / 1250)));
  const targetWordsPerChapter = Math.round(totalWords / targetChapterCount);

  console.log(`Concept chosen: "${concept.title}" (${concept.genre}) - ${targetChapterCount} chapters`);

  console.log("2/5 Designing outline & world bible...");
  const outlineRaw = await callOpenRouter({
    model: cfg.architectModel,
    jsonMode: true,
    maxTokens: 6000,
    systemPrompt: "You are a master story architect. Output ONLY valid JSON with no commentary.",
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
}`
  });
  const plan = parseJsonLoose(outlineRaw);

  const bookId = `book_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const bookRef = db.collection("marketplace").doc(bookId);

  await bookRef.set({
    title: concept.title,
    genre: concept.genre,
    premise: concept.premise,
    tone: concept.tone,
    targetPages: concept.targetPages || cfg.targetPages,
    targetChapterCount,
    targetWordsPerChapter,
    worldBible: plan.worldBible || {},
    outline: plan.outline,
    rollingSummary: "",
    status: "writing",
    published: false,
    autoGenerated: true,
    createdAt: Date.now(),
    updatedAt: Date.now()
  });

  let rollingSummary = "";
  let prevTail = "";
  let totalWordCount = 0;

  for (let i = 0; i < plan.outline.length; i++) {
    const chPlan = plan.outline[i];
    const num = chPlan.chapterNumber || i + 1;
    console.log(`3/5 Writing Chapter ${num}/${plan.outline.length}: ${chPlan.title}...`);

    const beats = (chPlan.beats || []).map((b, idx) => `${idx + 1}. ${b}`).join("\n");
    let prose = await callOpenRouter({
      model: cfg.writerModel,
      maxTokens: Math.max(6000, targetWordsPerChapter * 3),
      systemPrompt: "You are an acclaimed novelist. Write vivid, natural, page-turning prose. Never rush scenes, never use AI clichés, never use em dashes. Output ONLY the chapter prose.",
      userPrompt: `Chapter ${num}: "${chPlan.title}" of "${concept.title}".
Genre: ${concept.genre} | Tone: ${concept.tone} | Target: ~${targetWordsPerChapter} words.
WORLD BIBLE: ${JSON.stringify(plan.worldBible || {})}
STORY SO FAR: ${rollingSummary || "Opening chapter."}
PREVIOUS ENDING: ${prevTail || "Start of book."}
SCENE BEATS:\n${beats}`
    });

    if (cfg.enableEditor) {
      prose = await callOpenRouter({
        model: cfg.editorModel,
        maxTokens: Math.max(6000, targetWordsPerChapter * 3),
        systemPrompt: "You are a ruthless line editor. Remove clichés, tighten pacing, fix continuity, and ensure smooth readability without shortening the chapter. No em dashes. Output ONLY the edited prose.",
        userPrompt: `Edit Chapter ${num}: "${chPlan.title}". Tone: ${concept.tone}.\n\n${prose}`
      });
    }

    const words = prose.trim().split(/\s+/).filter(Boolean).length;
    totalWordCount += words;
    prevTail = prose.trim().split(/\s+/).slice(-300).join(" ");

    const sumRaw = await callOpenRouter({
      model: cfg.summarizerModel,
      jsonMode: true,
      maxTokens: 1500,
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

  console.log("4/5 Publishing to marketplace...");
  await bookRef.update({
    rollingSummary,
    totalWords: totalWordCount,
    status: "completed",
    published: true,
    publishedAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedAt: Date.now()
  });

  console.log(`5/5 Done! "${concept.title}" published (${totalWordCount} words).`);
}

main().catch((err) => {
  console.error("Engine failed:", err);
  process.exit(1);
});
