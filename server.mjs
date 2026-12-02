import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import { spawn, execFile } from "node:child_process";
import { parse } from "node:url";
import { createServer } from "node:http";
import next from "next";
import { Server } from "socket.io";

const isProd =
  process.argv.includes("--production") ||
  process.env.NODE_ENV === "production";
const dev = !isProd;
const hostname = "0.0.0.0";
const port = parseInt(process.env.PORT || "3000", 10);

const DATA_DIR = path.join(process.cwd(), "data");
const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
const DB_PATH = path.join(DATA_DIR, "db.json");
const TOOLS_PIPER_DIR = path.join(process.cwd(), "tools", "piper");

fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const PIPER_BIN_URL =
  "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip";
const PIPER_MODEL_URL =
  "https://huggingface.co/rhasspy/piper-voices/resolve/main/id/id_ID/news_tts/medium/id_ID-news_tts-medium.onnx";
const PIPER_MODEL_JSON_URL =
  "https://huggingface.co/rhasspy/piper-voices/resolve/main/id/id_ID/news_tts/medium/id_ID-news_tts-medium.onnx.json";

function findFileInDir(dir, targetName, maxDepth = 3) {
  if (!fs.existsSync(dir) || maxDepth < 0) return null;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === targetName.toLowerCase()) {
      return full;
    }
    if (entry.isDirectory()) {
      const nested = findFileInDir(full, targetName, maxDepth - 1);
      if (nested) return nested;
    }
  }
  return null;
}

function getPiperPaths() {
  const exeName = process.platform === "win32" ? "piper.exe" : "piper";
  const exe = findFileInDir(TOOLS_PIPER_DIR, exeName);
  const model = findFileInDir(TOOLS_PIPER_DIR, "id_ID-news_tts-medium.onnx");
  const modelJson = model ? `${model}.json` : null;
  const ready = Boolean(
    exe &&
      model &&
      modelJson &&
      fs.existsSync(modelJson) &&
      fs.statSync(model).size > 1000000
  );
  return { exe, model, ready };
}

function runCommandAsync(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(stderr || err.message));
      } else {
        resolve(stdout);
      }
    });
  });
}

async function downloadToFile(url, destPath) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) {
    throw new Error(`Gagal unduh (${res.status}) dari ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(destPath, buf);
}

async function setupPiperOffline() {
  fs.mkdirSync(TOOLS_PIPER_DIR, { recursive: true });

  const current = getPiperPaths();
  if (!current.exe) {
    const zipPath = path.join(TOOLS_PIPER_DIR, "piper_windows_amd64.zip");
    await downloadToFile(PIPER_BIN_URL, zipPath);
    try {
      await runCommandAsync(
        "tar.exe",
        ["-xf", zipPath, "-C", TOOLS_PIPER_DIR],
        TOOLS_PIPER_DIR
      );
    } catch {
      const psExe = path.join(
        process.env.SystemRoot || "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe"
      );
      await runCommandAsync(
        psExe,
        [
          "-NoProfile",
          "-Command",
          `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${TOOLS_PIPER_DIR}' -Force`,
        ],
        TOOLS_PIPER_DIR
      );
    }
    try {
      fs.unlinkSync(zipPath);
    } catch {
      // ignore cleanup error
    }
  }

  const modelPath = path.join(TOOLS_PIPER_DIR, "id_ID-news_tts-medium.onnx");
  const jsonPath = path.join(
    TOOLS_PIPER_DIR,
    "id_ID-news_tts-medium.onnx.json"
  );

  if (!fs.existsSync(modelPath) || fs.statSync(modelPath).size < 1000000) {
    await downloadToFile(PIPER_MODEL_URL, modelPath);
  }
  if (!fs.existsSync(jsonPath) || fs.statSync(jsonPath).size < 100) {
    await downloadToFile(PIPER_MODEL_JSON_URL, jsonPath);
  }

  const after = getPiperPaths();
  if (!after.ready) {
    throw new Error(
      "File mesin suara Piper tidak lengkap setelah proses unduh."
    );
  }
  return after;
}

function formatSpeechText(q, includeOptions) {
  let text = String(q.text || "")
    .replace(/\.\.\.+/g, ", ")
    .replace(/\r?\n+/g, ". ")
    .replace(/°/g, " derajat ")
    .replace(/cm²/gi, " sentimeter persegi")
    .replace(/km²/gi, " kilometer persegi")
    .replace(/\s+x\s+/gi, " kali ")
    .trim();

  if (includeOptions && Array.isArray(q.options) && q.options.length > 0) {
    const opts = q.options
      .map((o) => `Pilihan ${o.key}: ${o.text}`)
      .join(". ");
    text = `${text}. ${opts}.`;
  }
  return text;
}

function generateAudioWithPiper(speechText, outFileName) {
  return new Promise((resolve, reject) => {
    const { exe, model, ready } = getPiperPaths();
    if (!ready || !exe || !model) {
      reject(
        new Error(
          "Mesin suara Piper belum terpasang. Klik tombol Pasang Mesin Suara Indonesia terlebih dahulu."
        )
      );
      return;
    }

    const outPath = path.join(UPLOADS_DIR, outFileName);
    const child = spawn(exe, ["--model", model, "--output_file", outPath], {
      cwd: path.dirname(exe),
      windowsHide: true,
      shell: false,
    });

    let errText = "";
    child.stderr?.on("data", (d) => {
      errText += d.toString();
    });
    child.on("error", (err) => {
      reject(err);
    });
    child.on("close", (code) => {
      if (
        code === 0 &&
        fs.existsSync(outPath) &&
        fs.statSync(outPath).size > 100
      ) {
        resolve(`/uploads/${outFileName}`);
      } else {
        reject(
          new Error(
            errText || `Piper gagal membuat audio (exit code ${code}).`
          )
        );
      }
    });

    child.stdin.write(`${speechText}\n`, "utf-8");
    child.stdin.end();
  });
}

const MIME_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".m4v": "video/mp4",
  ".ogg": "video/ogg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
};

function getLanUrls() {
  const nets = os.networkInterfaces();
  const urls = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === "IPv4" && !net.internal) {
        urls.push(`http://${net.address}:${port}`);
      }
    }
  }
  if (urls.length === 0) {
    urls.push(`http://localhost:${port}`);
  }
  return urls;
}

function createEmptySprint() {
  return {
    questionIds: [],
    startedAt: null,
    progressByTeam: {},
    correctCountsByQuestion: {},
  };
}

const DEFAULT_RULES_CONFIG = {
  turnAnswerSec: 15,
  buzzWaitSec: 10,
  buzzAnswerSec: 15,
  turnCorrectPts: 100,
  turnHalfPts: 50,
  turnWrongPts: 0,
  stealCorrectPts: 50,
  stealHalfPts: 25,
  stealWrongPts: -25,
  buzzCorrectPts: 100,
  buzzHalfPts: 50,
  buzzWrongPts: -100,
};

function sanitizeRules(raw, fallback = DEFAULT_RULES_CONFIG) {
  const d = fallback || DEFAULT_RULES_CONFIG;
  const r = raw || {};
  const clampSec = (v, def) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n >= 1 && n <= 300 ? n : def;
  };
  const cleanPts = (v, def) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? n : def;
  };
  return {
    turnAnswerSec: clampSec(r.turnAnswerSec, d.turnAnswerSec),
    buzzWaitSec: clampSec(r.buzzWaitSec, d.buzzWaitSec),
    buzzAnswerSec: clampSec(r.buzzAnswerSec, d.buzzAnswerSec),
    turnCorrectPts: cleanPts(r.turnCorrectPts, d.turnCorrectPts),
    turnHalfPts: cleanPts(r.turnHalfPts, d.turnHalfPts),
    turnWrongPts: cleanPts(r.turnWrongPts, d.turnWrongPts),
    stealCorrectPts: cleanPts(r.stealCorrectPts, d.stealCorrectPts),
    stealHalfPts: cleanPts(r.stealHalfPts, d.stealHalfPts),
    stealWrongPts: cleanPts(r.stealWrongPts, d.stealWrongPts),
    buzzCorrectPts: cleanPts(r.buzzCorrectPts, d.buzzCorrectPts),
    buzzHalfPts: cleanPts(r.buzzHalfPts, d.buzzHalfPts),
    buzzWrongPts: cleanPts(r.buzzWrongPts, d.buzzWrongPts),
  };
}

function fmtSigned(n) {
  return n > 0 ? `+${n}` : `${n}`;
}

function createInitialDb() {
  const defaultTeams = [
    { id: "tim-1", name: "Kelompok 1", color: "#EF4444", pin: "101" },
    { id: "tim-2", name: "Kelompok 2", color: "#3B82F6", pin: "102" },
    { id: "tim-3", name: "Kelompok 3", color: "#10B981", pin: "103" },
    { id: "tim-4", name: "Kelompok 4", color: "#F59E0B", pin: "104" },
    { id: "tim-5", name: "Kelompok 5", color: "#8B5CF6", pin: "105" },
  ];

  const sessions = {
    SESI_1: {
      sessionId: "SESI_1",
      title: "Sesi 1 — Penyisihan Grup A",
      participantIds: ["tim-1", "tim-2", "tim-3"],
      scores: { "tim-1": 0, "tim-2": 0, "tim-3": 0 },
      completedQuestionIds: [],
      status: "ACTIVE",
      winnerIds: [],
      loserIds: [],
    },
    SESI_2: {
      sessionId: "SESI_2",
      title: "Sesi 2 — Penyisihan Grup B",
      participantIds: ["tim-4", "tim-5"],
      scores: { "tim-4": 0, "tim-5": 0 },
      completedQuestionIds: [],
      status: "PENDING",
      winnerIds: [],
      loserIds: [],
    },
    SESI_3: {
      sessionId: "SESI_3",
      title: "Sesi 3 — Kesempatan Kedua",
      participantIds: [],
      scores: {},
      completedQuestionIds: [],
      status: "PENDING",
      winnerIds: [],
      loserIds: [],
    },
    FINAL: {
      sessionId: "FINAL",
      title: "Babak Grand Final",
      participantIds: [],
      scores: {},
      completedQuestionIds: [],
      status: "PENDING",
      winnerIds: [],
      loserIds: [],
    },
    TIE_BREAKER: {
      sessionId: "TIE_BREAKER",
      title: "Babak Tie-Breaker",
      participantIds: [],
      scores: {},
      completedQuestionIds: [],
      status: "PENDING",
      winnerIds: [],
      loserIds: [],
    },
  };

  return {
    eventTitle: "LOMBA CERDAS CERMAT 2026",
    teams: defaultTeams,
    questions: [],
    sessions,
    tournament: {
      sesi1Winners: [],
      sesi1Losers: [],
      sesi2Winners: [],
      sesi2Losers: [],
      sesi3Winners: [],
      sesi3Losers: [],
      finalRanking: [],
    },
    sprintConfig: {
      enabled: true,
      rankPoints: [100, 75, 50],
      wrongPoints: 0,
    },
    rulesConfig: { ...DEFAULT_RULES_CONFIG },
    ttsConfig: {
      autoRead: true,
      includeOptionsInSpeech: true,
      autoStartTimerAfterRead: true,
      replayOnRebound: true,
      speechRate: 1.0,
    },
    live: {
      activeSessionId: "SESI_1",
      screenMode: "STANDBY",
      phase: "IDLE",
      currentQuestionId: null,
      activeTeamId: null,
      claimedTeamId: null,
      claimedFromPhase: null,
      blockedTeamIds: [],
      selectedOption: null,
      selectedOptionByTeamId: null,
      eliminatedOptions: [],
      reboundCount: 0,
      showAnswer: false,
      videoPlaying: false,
      videoResetSeq: 0,
      audioPlaying: false,
      audioResetSeq: 0,
      timer: {
        kind: "NONE",
        durationSec: 0,
        endsAt: null,
        timedOut: false,
      },
      buzzLogs: [],
      sprint: createEmptySprint(),
      lastEventText: "Sistem siap digunakan",
      turnRotationCursor: 0,
      soundcheckMode: false,
      lastSoundcheck: null,
    },
  };
}

function loadDb() {
  if (!fs.existsSync(DB_PATH)) {
    const fresh = createInitialDb();
    fs.writeFileSync(DB_PATH, JSON.stringify(fresh, null, 2), "utf-8");
    return fresh;
  }
  try {
    const raw = fs.readFileSync(DB_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    const defaults = createInitialDb();
    return {
      ...defaults,
      ...parsed,
      sessions: { ...defaults.sessions, ...(parsed.sessions || {}) },
      tournament: { ...defaults.tournament, ...(parsed.tournament || {}) },
      sprintConfig: {
        ...defaults.sprintConfig,
        ...(parsed.sprintConfig || {}),
      },
      rulesConfig: sanitizeRules(parsed.rulesConfig, defaults.rulesConfig),
      ttsConfig: {
        ...defaults.ttsConfig,
        ...(parsed.ttsConfig || {}),
      },
      live: {
        ...defaults.live,
        ...(parsed.live || {}),
        sprint: {
          ...defaults.live.sprint,
          ...((parsed.live && parsed.live.sprint) || {}),
        },
        timer: {
          ...defaults.live.timer,
          ...((parsed.live && parsed.live.timer) || {}),
        },
      },
    };
  } catch (err) {
    console.error("Gagal membaca db.json, membuat ulang state awal:", err);
    return createInitialDb();
  }
}

let db = loadDb();
let firstBuzzTimestamp = null;
const undoStack = [];

function saveDb() {
  try {
    const tmpPath = `${DB_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(db, null, 2), "utf-8");
    fs.renameSync(tmpPath, DB_PATH);
  } catch (err) {
    console.error("Gagal menyimpan db.json:", err);
  }
}

function pushUndo() {
  undoStack.push(
    JSON.stringify({
      sessions: db.sessions,
      tournament: db.tournament,
      live: db.live,
    })
  );
  if (undoStack.length > 15) {
    undoStack.shift();
  }
}

function serveUploadedFile(req, res) {
  const urlPath = decodeURIComponent((req.url || "").split("?")[0]);
  const relName = path.basename(urlPath.replace(/^\/uploads\//, ""));
  if (!relName || relName === "." || relName === "..") {
    res.writeHead(400);
    res.end("Invalid file path");
    return;
  }

  const filePath = path.join(UPLOADS_DIR, relName);
  if (!filePath.startsWith(UPLOADS_DIR) || !fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end("File not found");
    return;
  }

  const stat = fs.statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  const range = req.headers.range;

  if (range) {
    const parts = range.replace(/bytes=/, "").split("-");
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;

    if (
      Number.isNaN(start) ||
      Number.isNaN(end) ||
      start >= stat.size ||
      end >= stat.size ||
      start > end
    ) {
      res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
      res.end();
      return;
    }

    const chunkSize = end - start + 1;
    res.writeHead(206, {
      "Content-Range": `bytes ${start}-${end}/${stat.size}`,
      "Accept-Ranges": "bytes",
      "Content-Length": chunkSize,
      "Content-Type": contentType,
      "Cache-Control": "no-cache",
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    "Content-Length": stat.size,
    "Accept-Ranges": "bytes",
    "Content-Type": contentType,
    "Cache-Control": "no-cache",
  });
  fs.createReadStream(filePath).pipe(res);
}

function isPortInUse(targetPort) {
  return new Promise((resolve) => {
    const tester = net
      .createServer()
      .once("error", (err) => {
        resolve(err && err.code === "EADDRINUSE");
      })
      .once("listening", () => {
        tester.close(() => resolve(false));
      })
      .listen(targetPort, hostname);
  });
}

async function startApp() {
  const portBusy = await isPortInUse(port);
  if (portBusy) {
    console.error("====================================================");
    console.error(`  [ERROR] PORT ${port} SUDAH DIPAKAI PROSES LAIN!`);
    console.error("  Tutup jendela CMD server lama terlebih dahulu,");
    console.error("  lalu jalankan ulang JALANKAN-LOMBA.bat.");
    console.error("====================================================");
    process.exit(1);
  }

  if (dev) {
    const nextCacheDir = path.join(process.cwd(), ".next");
    if (fs.existsSync(nextCacheDir)) {
      try {
        fs.rmSync(nextCacheDir, { recursive: true, force: true });
        console.log("Membersihkan cache .next lama agar tidak korup...");
      } catch {
        // abaikan jika terkunci proses lain
      }
    }
  }

  const app = next({ dev, dir: process.cwd(), hostname, port });
  const handle = app.getRequestHandler();

  await app.prepare();

  const server = createServer((req, res) => {
    const parsedUrl = parse(req.url || "/", true);
    if (parsedUrl.pathname && parsedUrl.pathname.startsWith("/uploads/")) {
      serveUploadedFile(req, res);
      return;
    }
    handle(req, res, parsedUrl);
  });

  const io = new Server(server, {
    cors: { origin: "*" },
  });

  // Map socket.id -> { role, teamId }
  const clientRoles = new Map();

  function getConnectedTeamIds() {
    const set = new Set();
    for (const meta of clientRoles.values()) {
      if (meta.role === "play" && meta.teamId) {
        set.add(meta.teamId);
      }
    }
    return Array.from(set);
  }

  function buildPayloadForRole(role) {
    const isPrivileged = role === "host" || role === "admin";
    const sanitizedQuestions = db.questions.map((q) => {
      if (isPrivileged) return q;
      const revealScreen =
        role === "screen" &&
        db.live.showAnswer &&
        q.id === db.live.currentQuestionId;
      return {
        ...q,
        answer: revealScreen ? q.answer : "",
        correctOption: revealScreen ? q.correctOption || "" : "",
        notes: "",
      };
    });

    let liveForRole = db.live;
    if (!isPrivileged && db.live.sprint && db.live.sprint.progressByTeam) {
      const sanitizedProgress = {};
      for (const [tid, prog] of Object.entries(db.live.sprint.progressByTeam)) {
        sanitizedProgress[tid] = {
          ...prog,
          answers: (prog.answers || []).map((ans) => ({
            ...ans,
            selectedOption: "",
          })),
        };
      }
      liveForRole = {
        ...db.live,
        sprint: {
          ...db.live.sprint,
          progressByTeam: sanitizedProgress,
        },
      };
    }

    return {
      eventTitle: db.eventTitle,
      serverNow: Date.now(),
      teams: db.teams,
      connectedTeamIds: getConnectedTeamIds(),
      questions: sanitizedQuestions,
      sessions: db.sessions,
      tournament: db.tournament,
      sprintConfig: db.sprintConfig,
      rulesConfig: sanitizeRules(db.rulesConfig),
      ttsConfig: db.ttsConfig,
      piperReady: getPiperPaths().ready,
      live: liveForRole,
      canUndo: undoStack.length > 0,
      serverUrls: getLanUrls(),
    };
  }

  function broadcastSync() {
    const cacheByRole = new Map();
    for (const [socketId, meta] of clientRoles.entries()) {
      const targetSocket = io.sockets.sockets.get(socketId);
      if (!targetSocket) continue;
      if (!cacheByRole.has(meta.role)) {
        cacheByRole.set(meta.role, buildPayloadForRole(meta.role));
      }
      targetSocket.emit("state:sync", cacheByRole.get(meta.role));
    }
  }

  function playSound(type, teamIndex) {
    io.emit("sound:play", { type, teamIndex });
  }

  function getActiveSession() {
    return db.sessions[db.live.activeSessionId];
  }

  function markCurrentQuestionCompleted() {
    const session = getActiveSession();
    const qId = db.live.currentQuestionId;
    if (session && qId && !session.completedQuestionIds.includes(qId)) {
      session.completedQuestionIds.push(qId);
    }
  }

  function clearTimer() {
    db.live.timer = {
      kind: "NONE",
      durationSec: 0,
      endsAt: null,
      timedOut: false,
    };
  }

  function loadQuestionIntoLive(q, activeTeamId) {
    const session = getActiveSession();
    if (!q || !session) return;

    pushUndo();
    firstBuzzTimestamp = null;
    db.live.screenMode = "STAGE";
    db.live.currentQuestionId = q.id;
    db.live.showAnswer = false;
    db.live.blockedTeamIds = [];
    db.live.claimedTeamId = null;
    db.live.claimedFromPhase = null;
    db.live.selectedOption = null;
    db.live.selectedOptionByTeamId = null;
    db.live.eliminatedOptions = [];
    db.live.reboundCount = 0;
    db.live.buzzLogs = [];
    db.live.sprint = createEmptySprint();
    db.live.videoResetSeq += 1;
    db.live.videoPlaying = q.mediaType === "VIDEO";
    db.live.audioResetSeq += 1;
    db.live.audioPlaying = Boolean(db.ttsConfig?.autoRead);
    clearTimer();

    if (q.roundType === "GILIRAN") {
      const list = session.participantIds;
      let chosenTeamId = activeTeamId;
      if (!chosenTeamId && db.live.phase === "ENVELOPE_PICK" && db.live.activeTeamId) {
        chosenTeamId = db.live.activeTeamId;
      }
      if (!chosenTeamId && list.length > 0) {
        chosenTeamId = list[db.live.turnRotationCursor % list.length];
      }
      if (chosenTeamId && list.length > 0) {
        const chosenIdx = list.indexOf(chosenTeamId);
        if (chosenIdx >= 0) {
          db.live.turnRotationCursor = (chosenIdx + 1) % list.length;
        }
      }
      db.live.activeTeamId = chosenTeamId || null;
      db.live.phase = "TURN_READING";
      const team = db.teams.find((t) => t.id === chosenTeamId);
      db.live.lastEventText = `Soal Giliran untuk ${
        team ? team.name : "Kelompok"
      } ditampilkan`;
    } else {
      db.live.activeTeamId = null;
      db.live.phase = "BUZZ_OPEN";
      db.live.lastEventText =
        q.roundType === "TIE_BREAKER"
          ? "Soal Tie-Breaker ditampilkan — Bel langsung aktif!"
          : "Soal Adu Cepat ditampilkan — Bel langsung aktif!";
    }
  }

  // Server-side authoritative timer monitor
  setInterval(() => {
    const { timer, phase } = db.live;
    if (!timer.endsAt || timer.timedOut) return;

    const now = Date.now();
    if (now < timer.endsAt) return;

    timer.timedOut = true;
    playSound("timeout");

    if (phase === "TURN_ANSWERING") {
      const team = db.teams.find((t) => t.id === db.live.activeTeamId);
      if (team && !db.live.blockedTeamIds.includes(team.id)) {
        db.live.blockedTeamIds.push(team.id);
      }
      db.live.phase = "TURN_WAITING_STEAL";
      db.live.lastEventText = `Waktu habis untuk ${
        team ? team.name : "tim giliran"
      } — Siap dilempar 1x atau ditutup`;
      saveDb();
      broadcastSync();
      return;
    }

    if (phase === "BUZZ_OPEN" || phase === "STEAL_OPEN") {
      const waitSec = db.rulesConfig?.buzzWaitSec ?? 10;
      db.live.phase = "RESOLVED";
      db.live.videoPlaying = false;
      markCurrentQuestionCompleted();
      db.live.lastEventText =
        `Waktu tunggu bel habis (${waitSec} detik) — Tidak ada kelompok menekan bel`;
      saveDb();
      broadcastSync();
      return;
    }

    if (phase === "BUZZ_CLAIMED") {
      const ansSec = db.rulesConfig?.buzzAnswerSec ?? 15;
      const team = db.teams.find((t) => t.id === db.live.claimedTeamId);
      db.live.lastEventText = `Waktu menjawab ${ansSec} detik habis untuk ${
        team ? team.name : "penjawab"
      } — Operator silakan konfirmasi penilaian`;
      saveDb();
      broadcastSync();
    }
  }, 200);

  io.on("connection", (socket) => {
    clientRoles.set(socket.id, { role: "screen", teamId: null });
    socket.emit("state:sync", buildPayloadForRole("screen"));

    socket.on("client:register", ({ role, teamId }) => {
      const safeRole = ["screen", "host", "play", "admin"].includes(role)
        ? role
        : "screen";
      clientRoles.set(socket.id, { role: safeRole, teamId: teamId || null });
      socket.emit("state:sync", buildPayloadForRole(safeRole));
      if (safeRole === "play") {
        broadcastSync();
      }
    });

    socket.on("disconnect", () => {
      const prev = clientRoles.get(socket.id);
      clientRoles.delete(socket.id);
      if (prev?.role === "play") {
        broadcastSync();
      }
    });

    socket.on("player:verify_pin", ({ teamId, pin }, ack) => {
      const team = db.teams.find((t) => t.id === teamId);
      if (!team) {
        ack?.({ ok: false, error: "Kelompok tidak ditemukan." });
        return;
      }
      if (String(team.pin).trim() !== String(pin || "").trim()) {
        ack?.({ ok: false, error: "PIN kelompok tidak sesuai." });
        return;
      }
      clientRoles.set(socket.id, { role: "play", teamId: team.id });
      ack?.({ ok: true, team });
      broadcastSync();
    });

    socket.on("player:buzz", ({ teamId }) => {
      const now = Date.now();
      const team = db.teams.find((t) => t.id === teamId);
      if (!team) return;

      const teamIndex = db.teams.findIndex((t) => t.id === teamId);

      if (db.live.soundcheckMode) {
        db.live.lastSoundcheck = {
          teamId: team.id,
          teamName: team.name,
          teamColor: team.color,
          timestamp: now,
        };
        playSound("soundcheck", teamIndex);
        broadcastSync();
        return;
      }

      const session = getActiveSession();
      if (!session || !session.participantIds.includes(teamId)) return;

      const phase = db.live.phase;
      const isBuzzable = phase === "STEAL_OPEN" || phase === "BUZZ_OPEN";
      const isBlocked = db.live.blockedTeamIds.includes(teamId);
      const accepted = isBuzzable && !isBlocked;

      if (accepted && !firstBuzzTimestamp) {
        firstBuzzTimestamp = now;
      }

      const deltaMs = firstBuzzTimestamp ? Math.max(0, now - firstBuzzTimestamp) : 0;

      let reason = "Diterima";
      if (!isBuzzable) {
        reason =
          phase === "BUZZ_CLAIMED"
            ? "Kalah cepat (bel sudah terkunci)"
            : "Bel belum dibuka";
      } else if (isBlocked) {
        reason = "Sudah gagal di soal ini";
      }

      db.live.buzzLogs.push({
        teamId: team.id,
        teamName: team.name,
        teamColor: team.color,
        timestamp: now,
        deltaMs,
        accepted,
        reason,
      });

      if (!accepted) {
        broadcastSync();
        return;
      }

      // ATOMIC LOCK: langsung ubah phase sebelum proses lain masuk
      db.live.claimedFromPhase = phase;
      db.live.phase = "BUZZ_CLAIMED";
      db.live.claimedTeamId = team.id;
      db.live.videoPlaying = false; // Auto-Pause jika soal video sedang diputar
      db.live.audioPlaying = false; // Auto-Stop suara pembaca soal seketika!
      const buzzAnsSec = db.rulesConfig?.buzzAnswerSec ?? 15;
      db.live.timer = {
        kind: phase === "STEAL_OPEN" ? "STEAL_15" : "BUZZ_ANSWER_15",
        durationSec: buzzAnsSec,
        endsAt: now + buzzAnsSec * 1000,
        timedOut: false,
      };
      db.live.lastEventText = `${team.name} berhasil menekan bel!`;

      playSound("buzz", teamIndex);
      saveDb();
      broadcastSync();
    });

    socket.on("player:pick_envelope", ({ teamId, questionId }) => {
      if (db.live.phase !== "ENVELOPE_PICK") return;
      if (db.live.activeTeamId !== teamId) return;

      const session = getActiveSession();
      if (!session || session.completedQuestionIds.includes(questionId)) return;

      const q = db.questions.find(
        (item) =>
          item.id === questionId &&
          item.sessionId === db.live.activeSessionId &&
          item.roundType === "GILIRAN"
      );
      if (!q) return;

      loadQuestionIntoLive(q, teamId);
      const teamIndex = db.teams.findIndex((t) => t.id === teamId);
      playSound("soundcheck", teamIndex);
      saveDb();
      broadcastSync();
    });

    socket.on("player:select_option", ({ teamId, optionKey }) => {
      const { phase, activeTeamId, claimedTeamId } = db.live;
      const isTurnOwner =
        (phase === "TURN_READING" || phase === "TURN_ANSWERING") &&
        activeTeamId === teamId;
      const isBuzzClaimer =
        phase === "BUZZ_CLAIMED" && claimedTeamId === teamId;

      if (!isTurnOwner && !isBuzzClaimer) return;
      if (db.live.selectedOption) return; // Lock once selected

      const q = db.questions.find(
        (item) => item.id === db.live.currentQuestionId
      );
      if (!q || !Array.isArray(q.options)) return;
      const validOpt = q.options.find((opt) => opt.key === optionKey);
      if (!validOpt) return;
      if (db.live.eliminatedOptions.includes(optionKey)) return;

      db.live.selectedOption = optionKey;
      db.live.selectedOptionByTeamId = teamId;
      clearTimer();

      const team = db.teams.find((t) => t.id === teamId);
      const teamIndex = db.teams.findIndex((t) => t.id === teamId);
      db.live.lastEventText = `${
        team ? team.name : "Kelompok"
      } memilih jawaban ${optionKey}`;
      playSound("soundcheck", teamIndex);
      saveDb();
      broadcastSync();
    });

    socket.on("player:submit_sprint_answer", ({ teamId, questionId, optionKey }) => {
      if (db.live.phase !== "SPRINT_ACTIVE") return;
      const session = getActiveSession();
      if (!session || !session.participantIds.includes(teamId)) return;

      const sprint = db.live.sprint;
      const progress = sprint?.progressByTeam?.[teamId];
      if (!sprint || !progress) return;
      if (progress.currentIndex >= sprint.questionIds.length) return;

      const expectedQId = sprint.questionIds[progress.currentIndex];
      if (expectedQId !== questionId) return;

      const q = db.questions.find((item) => item.id === questionId);
      if (!q) return;

      const now = Date.now();
      const chosenKey = String(optionKey || "").trim();
      if (!chosenKey) return;

      let isCorrect = false;
      if (q.correctOption) {
        isCorrect = q.correctOption === chosenKey;
      } else if (q.answer) {
        const chosenOpt = (q.options || []).find((o) => o.key === chosenKey);
        const normAns = q.answer.trim().toLowerCase();
        isCorrect =
          normAns === chosenKey.toLowerCase() ||
          (chosenOpt && chosenOpt.text.trim().toLowerCase() === normAns);
      }

      let pointsAwarded = 0;
      let correctRank = null;
      const team = db.teams.find((t) => t.id === teamId);
      const teamIndex = db.teams.findIndex((t) => t.id === teamId);

      if (isCorrect) {
        const prevCount = sprint.correctCountsByQuestion[questionId] || 0;
        const nextRank = prevCount + 1;
        sprint.correctCountsByQuestion[questionId] = nextRank;
        correctRank = nextRank;

        const rankPoints = Array.isArray(db.sprintConfig?.rankPoints)
          ? db.sprintConfig.rankPoints
          : [100, 75, 50];
        const idx = Math.min(nextRank - 1, rankPoints.length - 1);
        pointsAwarded = Number(rankPoints[idx] ?? 50);
        playSound("soundcheck", teamIndex);
      } else {
        pointsAwarded = Number(db.sprintConfig?.wrongPoints ?? 0);
      }

      session.scores[teamId] = (session.scores[teamId] ?? 0) + pointsAwarded;
      progress.sprintScore += pointsAwarded;
      progress.answers.push({
        questionId,
        selectedOption: chosenKey,
        isCorrect,
        pointsAwarded,
        correctRank,
        answeredAt: now,
      });
      progress.currentIndex += 1;

      if (!session.completedQuestionIds.includes(questionId)) {
        session.completedQuestionIds.push(questionId);
      }

      if (progress.currentIndex >= sprint.questionIds.length) {
        progress.finishedAt = now;
      }

      if (isCorrect) {
        db.live.lastEventText = `${
          team ? team.name : teamId
        } benar soal #${progress.currentIndex} (+${pointsAwarded} poin!)`;
      }

      const allFinished = session.participantIds.every(
        (tid) => sprint.progressByTeam[tid]?.finishedAt !== null
      );
      if (allFinished) {
        db.live.phase = "SPRINT_FINISHED";
        db.live.lastEventText =
          "Adu Cepat Versi 2 selesai — Semua kelompok telah menyelesaikan paket soal!";
        playSound("correct");
      }

      saveDb();
      broadcastSync();
    });

    // ============ HOST CONTROLS ============

    socket.on("host:set_screen_mode", ({ mode }) => {
      if (!["STANDBY", "STAGE", "BRACKET", "PODIUM"].includes(mode)) return;
      db.live.screenMode = mode;
      saveDb();
      broadcastSync();
    });

    socket.on("host:toggle_soundcheck", ({ enabled }) => {
      db.live.soundcheckMode = Boolean(enabled);
      if (!db.live.soundcheckMode) {
        db.live.lastSoundcheck = null;
      }
      db.live.lastEventText = db.live.soundcheckMode
        ? "Mode Soundcheck Bel Aktif — Peserta silakan tes tekan bel"
        : "Mode Soundcheck dimatikan";
      saveDb();
      broadcastSync();
    });

    socket.on("host:select_session", ({ sessionId, participantIds }) => {
      const session = db.sessions[sessionId];
      if (!session) return;

      pushUndo();
      db.live.activeSessionId = sessionId;

      if (Array.isArray(participantIds)) {
        session.participantIds = participantIds;
        const nextScores = {};
        for (const id of participantIds) {
          nextScores[id] = session.scores[id] ?? 0;
        }
        session.scores = nextScores;
      }

      if (session.status === "PENDING" && session.participantIds.length > 0) {
        session.status = "ACTIVE";
      }

      if (db.live.screenMode === "BRACKET" || db.live.screenMode === "PODIUM") {
        db.live.screenMode = "STAGE";
      }

      db.live.phase = "IDLE";
      db.live.currentQuestionId = null;
      db.live.activeTeamId = null;
      db.live.claimedTeamId = null;
      db.live.claimedFromPhase = null;
      db.live.blockedTeamIds = [];
      db.live.selectedOption = null;
      db.live.selectedOptionByTeamId = null;
      db.live.eliminatedOptions = [];
      db.live.reboundCount = 0;
      db.live.showAnswer = false;
      db.live.videoPlaying = false;
      db.live.audioPlaying = false;
      db.live.buzzLogs = [];
      db.live.sprint = createEmptySprint();
      db.live.turnRotationCursor = 0;
      clearTimer();
      db.live.lastEventText = `Berpindah ke ${session.title}`;
      saveDb();
      broadcastSync();
    });

    socket.on("host:reset_session", ({ sessionId, participantIds }) => {
      const session = db.sessions[sessionId];
      if (!session) return;
      pushUndo();

      if (Array.isArray(participantIds)) {
        session.participantIds = participantIds;
      }
      const freshScores = {};
      for (const id of session.participantIds) {
        freshScores[id] = 0;
      }
      session.scores = freshScores;
      session.completedQuestionIds = [];
      session.status = "ACTIVE";
      session.winnerIds = [];
      session.loserIds = [];

      if (db.live.activeSessionId === sessionId) {
        db.live.phase = "IDLE";
        db.live.currentQuestionId = null;
        db.live.activeTeamId = null;
        db.live.claimedTeamId = null;
        db.live.claimedFromPhase = null;
        db.live.blockedTeamIds = [];
        db.live.selectedOption = null;
        db.live.selectedOptionByTeamId = null;
        db.live.eliminatedOptions = [];
        db.live.reboundCount = 0;
        db.live.showAnswer = false;
        db.live.videoPlaying = false;
        db.live.audioPlaying = false;
        db.live.buzzLogs = [];
        db.live.sprint = createEmptySprint();
        db.live.turnRotationCursor = 0;
        clearTimer();
      }
      db.live.lastEventText = `${session.title} di-reset ke skor 0`;
      saveDb();
      broadcastSync();
    });

    socket.on("host:start_envelope_pick", ({ activeTeamId } = {}) => {
      const session = getActiveSession();
      if (!session || session.participantIds.length === 0) return;

      pushUndo();
      firstBuzzTimestamp = null;
      const list = session.participantIds;
      const chosen =
        activeTeamId && list.includes(activeTeamId)
          ? activeTeamId
          : list[db.live.turnRotationCursor % list.length];

      db.live.screenMode = "STAGE";
      db.live.phase = "ENVELOPE_PICK";
      db.live.currentQuestionId = null;
      db.live.activeTeamId = chosen;
      db.live.claimedTeamId = null;
      db.live.claimedFromPhase = null;
      db.live.blockedTeamIds = [];
      db.live.selectedOption = null;
      db.live.selectedOptionByTeamId = null;
      db.live.eliminatedOptions = [];
      db.live.reboundCount = 0;
      db.live.buzzLogs = [];
      db.live.sprint = createEmptySprint();
      db.live.showAnswer = false;
      db.live.videoPlaying = false;
      db.live.audioPlaying = false;
      clearTimer();

      const team = db.teams.find((t) => t.id === chosen);
      db.live.lastEventText = `${
        team ? team.name : "Kelompok"
      } silakan pilih nomor amplop soal!`;
      saveDb();
      broadcastSync();
    });

    socket.on("host:load_question", ({ questionId, activeTeamId }) => {
      const q = db.questions.find((item) => item.id === questionId);
      if (!q) return;
      loadQuestionIntoLive(q, activeTeamId);
      saveDb();
      broadcastSync();
    });

    socket.on("host:start_sprint", () => {
      const session = getActiveSession();
      if (!session || session.participantIds.length === 0) return;
      if (!db.sprintConfig?.enabled) return;

      const sprintQuestions = db.questions
        .filter(
          (q) =>
            q.sessionId === db.live.activeSessionId &&
            q.roundType === "ADU_CEPAT_V2"
        )
        .sort((a, b) => a.order - b.order);

      if (sprintQuestions.length === 0) return;

      pushUndo();
      clearTimer();
      firstBuzzTimestamp = null;
      db.live.screenMode = "STAGE";
      db.live.phase = "SPRINT_ACTIVE";
      db.live.currentQuestionId = null;
      db.live.activeTeamId = null;
      db.live.claimedTeamId = null;
      db.live.claimedFromPhase = null;
      db.live.blockedTeamIds = [];
      db.live.selectedOption = null;
      db.live.selectedOptionByTeamId = null;
      db.live.eliminatedOptions = [];
      db.live.reboundCount = 0;
      db.live.showAnswer = false;
      db.live.videoPlaying = false;
      db.live.audioPlaying = false;
      db.live.buzzLogs = [];

      const progressByTeam = {};
      for (const tid of session.participantIds) {
        progressByTeam[tid] = {
          currentIndex: 0,
          finishedAt: null,
          answers: [],
          sprintScore: 0,
        };
      }

      db.live.sprint = {
        questionIds: sprintQuestions.map((q) => q.id),
        startedAt: Date.now(),
        progressByTeam,
        correctCountsByQuestion: {},
      };
      db.live.lastEventText = `Adu Cepat Versi 2 (${sprintQuestions.length} Soal Sprint) dimulai!`;
      playSound("buzz", 0);
      saveDb();
      broadcastSync();
    });

    socket.on("host:end_sprint", () => {
      if (db.live.phase !== "SPRINT_ACTIVE") return;
      pushUndo();
      db.live.phase = "SPRINT_FINISHED";
      db.live.lastEventText = "Adu Cepat Versi 2 diakhiri oleh operator";
      playSound("correct");
      saveDb();
      broadcastSync();
    });

    socket.on("host:select_option", ({ optionKey }) => {
      const { phase, activeTeamId, claimedTeamId } = db.live;
      if (optionKey === null || optionKey === "") {
        db.live.selectedOption = null;
        db.live.selectedOptionByTeamId = null;
      } else {
        db.live.selectedOption = optionKey;
        db.live.selectedOptionByTeamId =
          phase === "BUZZ_CLAIMED" ? claimedTeamId : activeTeamId;
      }
      saveDb();
      broadcastSync();
    });

    socket.on("host:set_active_team", ({ teamId }) => {
      const session = getActiveSession();
      if (!session || !session.participantIds.includes(teamId)) return;
      db.live.activeTeamId = teamId;
      saveDb();
      broadcastSync();
    });

    socket.on("host:start_timer", () => {
      const now = Date.now();
      const { phase } = db.live;
      const rules = sanitizeRules(db.rulesConfig);
      if (phase === "TURN_READING" || phase === "TURN_ANSWERING") {
        db.live.phase = "TURN_ANSWERING";
        db.live.timer = {
          kind: "TURN_15",
          durationSec: rules.turnAnswerSec,
          endsAt: now + rules.turnAnswerSec * 1000,
          timedOut: false,
        };
        db.live.lastEventText = `Timer Giliran ${rules.turnAnswerSec} detik dimulai`;
      } else if (phase === "BUZZ_OPEN" || phase === "STEAL_OPEN") {
        db.live.timer = {
          kind: "BUZZ_WAIT_10",
          durationSec: rules.buzzWaitSec,
          endsAt: now + rules.buzzWaitSec * 1000,
          timedOut: false,
        };
        db.live.lastEventText = `Timer tunggu bel ${rules.buzzWaitSec} detik dimulai`;
      }
      saveDb();
      broadcastSync();
    });

    socket.on("host:stop_timer", () => {
      clearTimer();
      saveDb();
      broadcastSync();
    });

    socket.on("host:video_control", ({ playing, reset }) => {
      if (reset) {
        db.live.videoResetSeq += 1;
      }
      db.live.videoPlaying = Boolean(playing);
      saveDb();
      broadcastSync();
    });

    socket.on("host:audio_control", ({ playing, reset }) => {
      if (reset) {
        db.live.audioResetSeq += 1;
      }
      db.live.audioPlaying = Boolean(playing);
      saveDb();
      broadcastSync();
    });

    socket.on("host:save_tts_config", ({ ttsConfig }) => {
      if (!ttsConfig) return;
      db.ttsConfig = {
        ...db.ttsConfig,
        ...ttsConfig,
        speechRate: Number(ttsConfig.speechRate ?? db.ttsConfig.speechRate ?? 1),
      };
      saveDb();
      broadcastSync();
    });

    socket.on("screen:audio_ended", ({ questionId, resetSeq }) => {
      if (db.live.currentQuestionId !== questionId) return;
      if (db.live.audioResetSeq !== resetSeq) return;
      if (!db.live.audioPlaying) return;

      db.live.audioPlaying = false;

      if (db.ttsConfig?.autoStartTimerAfterRead && !db.live.timer.endsAt) {
        const now = Date.now();
        const rules = sanitizeRules(db.rulesConfig);
        if (db.live.phase === "TURN_READING") {
          db.live.phase = "TURN_ANSWERING";
          db.live.timer = {
            kind: "TURN_15",
            durationSec: rules.turnAnswerSec,
            endsAt: now + rules.turnAnswerSec * 1000,
            timedOut: false,
          };
          db.live.lastEventText =
            `Selesai dibacakan — Timer Giliran ${rules.turnAnswerSec} detik dimulai!`;
        } else if (
          db.live.phase === "BUZZ_OPEN" ||
          db.live.phase === "STEAL_OPEN"
        ) {
          db.live.timer = {
            kind: "BUZZ_WAIT_10",
            durationSec: rules.buzzWaitSec,
            endsAt: now + rules.buzzWaitSec * 1000,
            timedOut: false,
          };
          db.live.lastEventText =
            `Selesai dibacakan — Timer tunggu bel ${rules.buzzWaitSec} detik dimulai!`;
        }
      }

      saveDb();
      broadcastSync();
    });

    socket.on("host:judge", ({ outcome }) => {
      const session = getActiveSession();
      if (!session) return;
      const { phase, activeTeamId, claimedTeamId, claimedFromPhase } = db.live;
      const rules = sanitizeRules(db.rulesConfig);

      pushUndo();
      clearTimer();
      db.live.videoPlaying = false;
      db.live.audioPlaying = false;

      // 1) Babak Giliran: Pemilik Giliran
      if (phase === "TURN_READING" || phase === "TURN_ANSWERING") {
        if (!activeTeamId) return;
        const team = db.teams.find((t) => t.id === activeTeamId);
        const name = team ? team.name : activeTeamId;

        if (outcome === "CORRECT") {
          session.scores[activeTeamId] =
            (session.scores[activeTeamId] ?? 0) + rules.turnCorrectPts;
          db.live.phase = "RESOLVED";
          markCurrentQuestionCompleted();
          db.live.lastEventText = `${name} BENAR (${fmtSigned(rules.turnCorrectPts)})`;
          playSound("correct");
        } else if (outcome === "HALF") {
          session.scores[activeTeamId] =
            (session.scores[activeTeamId] ?? 0) + rules.turnHalfPts;
          db.live.phase = "RESOLVED";
          markCurrentQuestionCompleted();
          db.live.lastEventText = `${name} SETENGAH BENAR (${fmtSigned(rules.turnHalfPts)}) — Soal selesai`;
          playSound("correct");
        } else {
          if (rules.turnWrongPts !== 0) {
            session.scores[activeTeamId] =
              (session.scores[activeTeamId] ?? 0) + rules.turnWrongPts;
          }
          if (!db.live.blockedTeamIds.includes(activeTeamId)) {
            db.live.blockedTeamIds.push(activeTeamId);
          }
          if (
            db.live.selectedOption &&
            !db.live.eliminatedOptions.includes(db.live.selectedOption)
          ) {
            db.live.eliminatedOptions.push(db.live.selectedOption);
          }
          db.live.selectedOption = null;
          db.live.selectedOptionByTeamId = null;
          db.live.phase = "TURN_WAITING_STEAL";
          db.live.lastEventText = `${name} SALAH (${fmtSigned(rules.turnWrongPts)}) — Siap Lempar Rebutan 1x`;
          playSound("wrong");
        }
        saveDb();
        broadcastSync();
        return;
      }

      // 2) Lempar Rebutan (1x lempar)
      if (phase === "BUZZ_CLAIMED" && claimedFromPhase === "STEAL_OPEN") {
        if (!claimedTeamId) return;
        const team = db.teams.find((t) => t.id === claimedTeamId);
        const name = team ? team.name : claimedTeamId;

        if (outcome === "CORRECT") {
          session.scores[claimedTeamId] =
            (session.scores[claimedTeamId] ?? 0) + rules.stealCorrectPts;
          db.live.lastEventText = `${name} merebut & BENAR (${fmtSigned(rules.stealCorrectPts)})`;
          playSound("correct");
        } else if (outcome === "HALF") {
          session.scores[claimedTeamId] =
            (session.scores[claimedTeamId] ?? 0) + rules.stealHalfPts;
          db.live.lastEventText = `${name} merebut & SETENGAH BENAR (${fmtSigned(rules.stealHalfPts)})`;
          playSound("correct");
        } else {
          session.scores[claimedTeamId] =
            (session.scores[claimedTeamId] ?? 0) + rules.stealWrongPts;
          db.live.lastEventText = `${name} gagal merebut (${fmtSigned(rules.stealWrongPts)}) — Soal selesai`;
          playSound("wrong");
        }

        db.live.phase = "RESOLVED";
        markCurrentQuestionCompleted();
        saveDb();
        broadcastSync();
        return;
      }

      // 3) Babak Adu Cepat atau Tie-Breaker
      if (phase === "BUZZ_CLAIMED" && claimedFromPhase === "BUZZ_OPEN") {
        if (!claimedTeamId) return;
        const team = db.teams.find((t) => t.id === claimedTeamId);
        const name = team ? team.name : claimedTeamId;

        if (outcome === "CORRECT") {
          session.scores[claimedTeamId] =
            (session.scores[claimedTeamId] ?? 0) + rules.buzzCorrectPts;
          db.live.phase = "RESOLVED";
          markCurrentQuestionCompleted();
          db.live.lastEventText = `${name} BENAR (${fmtSigned(rules.buzzCorrectPts)})`;
          playSound("correct");
        } else if (outcome === "HALF") {
          session.scores[claimedTeamId] =
            (session.scores[claimedTeamId] ?? 0) + rules.buzzHalfPts;
          db.live.phase = "RESOLVED";
          markCurrentQuestionCompleted();
          db.live.lastEventText = `${name} SETENGAH BENAR (${fmtSigned(rules.buzzHalfPts)})`;
          playSound("correct");
        } else {
          session.scores[claimedTeamId] =
            (session.scores[claimedTeamId] ?? 0) + rules.buzzWrongPts;
          if (!db.live.blockedTeamIds.includes(claimedTeamId)) {
            db.live.blockedTeamIds.push(claimedTeamId);
          }
          if (
            db.live.selectedOption &&
            !db.live.eliminatedOptions.includes(db.live.selectedOption)
          ) {
            db.live.eliminatedOptions.push(db.live.selectedOption);
          }
          db.live.selectedOption = null;
          db.live.selectedOptionByTeamId = null;
          playSound("wrong");

          const remaining = session.participantIds.filter(
            (id) => !db.live.blockedTeamIds.includes(id)
          );

          if (db.live.reboundCount < 1 && remaining.length > 0) {
            db.live.phase = "REBOUND_READY";
            db.live.claimedTeamId = null;
            db.live.lastEventText = `${name} SALAH (${fmtSigned(rules.buzzWrongPts)}) — Siap Buka Rebound (maks 1x)`;
          } else {
            db.live.phase = "RESOLVED";
            db.live.claimedTeamId = null;
            markCurrentQuestionCompleted();
            db.live.lastEventText = `${name} SALAH (${fmtSigned(rules.buzzWrongPts)}) — Soal selesai`;
          }
        }
        saveDb();
        broadcastSync();
      }
    });

    socket.on("host:open_steal", () => {
      if (db.live.phase !== "TURN_WAITING_STEAL") return;
      pushUndo();
      firstBuzzTimestamp = null;
      db.live.phase = "STEAL_OPEN";
      db.live.claimedTeamId = null;
      db.live.selectedOption = null;
      db.live.selectedOptionByTeamId = null;
      db.live.buzzLogs = [];
      db.live.audioPlaying = false;
      clearTimer();
      db.live.lastEventText =
        "Lempar Rebutan dibuka! Kelompok lain silakan tekan bel";
      saveDb();
      broadcastSync();
    });

    socket.on("host:open_rebound", () => {
      if (db.live.phase !== "REBOUND_READY" || db.live.reboundCount >= 1) {
        return;
      }
      pushUndo();
      firstBuzzTimestamp = null;
      db.live.reboundCount += 1;
      db.live.phase = "BUZZ_OPEN";
      db.live.claimedTeamId = null;
      db.live.selectedOption = null;
      db.live.selectedOptionByTeamId = null;
      db.live.buzzLogs = [];
      clearTimer();

      const q = db.questions.find(
        (item) => item.id === db.live.currentQuestionId
      );
      if (q && q.mediaType === "VIDEO") {
        db.live.videoPlaying = true; // Auto-Resume video saat Rebound!
      }
      db.live.audioResetSeq += 1;
      db.live.audioPlaying = Boolean(db.ttsConfig?.replayOnRebound);

      db.live.lastEventText =
        "Rebound dibuka! Kelompok tersisa silakan tekan bel";
      saveDb();
      broadcastSync();
    });

    socket.on("host:close_question", () => {
      pushUndo();
      clearTimer();
      db.live.videoPlaying = false;
      db.live.audioPlaying = false;
      db.live.phase = "RESOLVED";
      markCurrentQuestionCompleted();
      db.live.lastEventText = "Soal ditutup oleh operator";
      saveDb();
      broadcastSync();
    });

    socket.on("host:toggle_show_answer", ({ show }) => {
      db.live.showAnswer =
        typeof show === "boolean" ? show : !db.live.showAnswer;
      saveDb();
      broadcastSync();
    });

    socket.on("host:adjust_score", ({ teamId, delta }) => {
      const session = getActiveSession();
      if (!session || !session.participantIds.includes(teamId)) return;
      pushUndo();
      session.scores[teamId] =
        (session.scores[teamId] ?? 0) + Number(delta || 0);
      const team = db.teams.find((t) => t.id === teamId);
      db.live.lastEventText = `Koreksi skor ${team ? team.name : teamId}: ${
        delta >= 0 ? "+" : ""
      }${delta}`;
      saveDb();
      broadcastSync();
    });

    socket.on("host:set_score", ({ teamId, score }) => {
      const session = getActiveSession();
      if (!session || !session.participantIds.includes(teamId)) return;
      pushUndo();
      session.scores[teamId] = Number(score || 0);
      const team = db.teams.find((t) => t.id === teamId);
      db.live.lastEventText = `Skor ${
        team ? team.name : teamId
      } diatur ke ${score}`;
      saveDb();
      broadcastSync();
    });

    socket.on("host:undo", () => {
      const raw = undoStack.pop();
      if (!raw) return;
      try {
        const snap = JSON.parse(raw);
        db.sessions = snap.sessions;
        db.tournament = snap.tournament;
        db.live = snap.live;
        db.live.lastEventText = "Aksi terakhir dibatalkan (Undo)";
        saveDb();
        broadcastSync();
      } catch (err) {
        console.error("Gagal undo:", err);
      }
    });

    socket.on("host:complete_session", ({ sessionId, orderedIds }) => {
      const targetId = sessionId || db.live.activeSessionId;
      const session = db.sessions[targetId];
      if (!session) return;

      pushUndo();
      const sorted = Array.isArray(orderedIds) && orderedIds.length > 0
        ? orderedIds
        : [...session.participantIds].sort(
            (a, b) => (session.scores[b] ?? 0) - (session.scores[a] ?? 0)
          );

      session.status = "COMPLETED";

      if (targetId === "SESI_1") {
        const winners = sorted.slice(0, 1);
        const losers = sorted.slice(1);
        session.winnerIds = winners;
        session.loserIds = losers;
        db.tournament.sesi1Winners = winners;
        db.tournament.sesi1Losers = losers;
      } else if (targetId === "SESI_2") {
        const winners = sorted.slice(0, 1);
        const losers = sorted.slice(1);
        session.winnerIds = winners;
        session.loserIds = losers;
        db.tournament.sesi2Winners = winners;
        db.tournament.sesi2Losers = losers;
      } else if (targetId === "SESI_3") {
        const winners = sorted.slice(0, 1);
        const losers = sorted.slice(1);
        session.winnerIds = winners;
        session.loserIds = losers;
        db.tournament.sesi3Winners = winners;
        db.tournament.sesi3Losers = losers;
      } else if (targetId === "FINAL") {
        session.winnerIds = sorted.slice(0, 3);
        session.loserIds = [];
        db.tournament.finalRanking = sorted.slice(0, 3);
      }

      // Auto-populate Sesi 3 & Final participant suggestions if not yet played/completed
      if (
        db.sessions.SESI_3.status !== "COMPLETED" &&
        db.sessions.SESI_3.completedQuestionIds.length === 0
      ) {
        const s3Participants = [
          ...db.tournament.sesi1Losers,
          ...db.tournament.sesi2Losers,
        ];
        db.sessions.SESI_3.participantIds = s3Participants;
        const s3Scores = {};
        for (const id of s3Participants) s3Scores[id] = 0;
        db.sessions.SESI_3.scores = s3Scores;
      }

      if (
        db.sessions.FINAL.status !== "COMPLETED" &&
        db.sessions.FINAL.completedQuestionIds.length === 0
      ) {
        const finalParticipants = [
          ...db.tournament.sesi1Winners,
          ...db.tournament.sesi2Winners,
          ...db.tournament.sesi3Winners,
        ];
        db.sessions.FINAL.participantIds = finalParticipants;
        const fScores = {};
        for (const id of finalParticipants) fScores[id] = 0;
        db.sessions.FINAL.scores = fScores;
      }

      db.live.screenMode = targetId === "FINAL" ? "PODIUM" : "BRACKET";
      db.live.lastEventText = `${session.title} selesai & hasil bagan diperbarui!`;
      saveDb();
      broadcastSync();
    });

    // ============ ADMIN CONTROLS ============

    socket.on("admin:save_settings", ({ eventTitle, teams }, ack) => {
      if (typeof eventTitle === "string" && eventTitle.trim()) {
        db.eventTitle = eventTitle.trim();
      }
      if (Array.isArray(teams)) {
        db.teams = teams.map((t, i) => ({
          id: t.id || `tim-${i + 1}`,
          name: String(t.name || `Kelompok ${i + 1}`).trim(),
          color: t.color || "#3B82F6",
          pin: String(t.pin || `10${i + 1}`).trim(),
        }));
      }
      saveDb();
      broadcastSync();
      ack?.({ ok: true });
    });

    socket.on("admin:save_question", ({ question }, ack) => {
      if (!question || !question.text?.trim()) {
        ack?.({ ok: false, error: "Teks soal wajib diisi." });
        return;
      }
      const existingIdx = db.questions.findIndex((q) => q.id === question.id);
      const cleanOptions = Array.isArray(question.options)
        ? question.options
            .filter((o) => o && o.key && String(o.text || "").trim() !== "")
            .map((o) => ({ key: o.key, text: String(o.text).trim() }))
        : [];
      const correctOption =
        cleanOptions.length > 0 && question.correctOption
          ? String(question.correctOption).trim()
          : "";
      let resolvedAnswer = String(question.answer || "").trim();
      if (!resolvedAnswer && correctOption) {
        const match = cleanOptions.find((o) => o.key === correctOption);
        resolvedAnswer = match ? `${match.key}. ${match.text}` : correctOption;
      }

      const validSubjects = new Set(["AGAMA", "UMUM", "PRODUKTIF"]);
      const cleanSubject = validSubjects.has(question.subject)
        ? question.subject
        : undefined;

      const cleanQ = {
        id: question.id || `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        sessionId: question.sessionId || "SESI_1",
        roundType: question.roundType || "GILIRAN",
        ...(cleanSubject ? { subject: cleanSubject } : {}),
        order: Number(question.order || 1),
        text: String(question.text).trim(),
        answer: resolvedAnswer,
        options: cleanOptions,
        correctOption,
        mediaType: question.mediaType || "NONE",
        mediaUrl: String(question.mediaUrl || "").trim(),
        audioUrl: String(question.audioUrl || "").trim(),
        notes: String(question.notes || "").trim(),
      };

      if (existingIdx >= 0) {
        db.questions[existingIdx] = cleanQ;
      } else {
        db.questions.push(cleanQ);
      }
      saveDb();
      broadcastSync();
      ack?.({ ok: true, question: cleanQ });
    });

    socket.on("admin:delete_question", ({ questionId }, ack) => {
      db.questions = db.questions.filter((q) => q.id !== questionId);
      if (db.live.currentQuestionId === questionId) {
        db.live.currentQuestionId = null;
        db.live.phase = "IDLE";
      }
      saveDb();
      broadcastSync();
      ack?.({ ok: true });
    });

    socket.on("admin:import_questions", ({ questions, replace }, ack) => {
      if (!Array.isArray(questions)) {
        ack?.({ ok: false, error: "Format data soal tidak valid." });
        return;
      }
      const validSubjects = new Set(["AGAMA", "UMUM", "PRODUKTIF"]);
      const sanitized = questions.map((q, idx) => ({
        id: q.id || `q-${Date.now()}-${idx}`,
        sessionId: q.sessionId || "SESI_1",
        roundType: q.roundType || "GILIRAN",
        ...(validSubjects.has(q.subject) ? { subject: q.subject } : {}),
        order: Number(q.order || idx + 1),
        text: String(q.text || "").trim(),
        answer: String(q.answer || "").trim(),
        options: Array.isArray(q.options)
          ? q.options
              .filter((o) => o && o.key && String(o.text || "").trim() !== "")
              .map((o) => ({ key: o.key, text: String(o.text).trim() }))
          : [],
        correctOption: q.correctOption ? String(q.correctOption).trim() : "",
        mediaType: q.mediaType || "NONE",
        mediaUrl: String(q.mediaUrl || "").trim(),
        audioUrl: String(q.audioUrl || "").trim(),
        notes: String(q.notes || "").trim(),
      }));
      db.questions = replace ? sanitized : [...db.questions, ...sanitized];
      saveDb();
      broadcastSync();
      ack?.({ ok: true, count: sanitized.length });
    });

    socket.on("admin:save_sprint_config", ({ sprintConfig }, ack) => {
      if (!sprintConfig) {
        ack?.({ ok: false });
        return;
      }
      const pts = Array.isArray(sprintConfig.rankPoints)
        ? sprintConfig.rankPoints.map((n) => Number(n || 0))
        : [100, 75, 50];
      db.sprintConfig = {
        enabled: Boolean(sprintConfig.enabled),
        rankPoints: [pts[0] ?? 100, pts[1] ?? 75, pts[2] ?? 50],
        wrongPoints: Number(sprintConfig.wrongPoints ?? 0),
      };
      saveDb();
      broadcastSync();
      ack?.({ ok: true });
    });

    socket.on("admin:save_rules_config", ({ rulesConfig }, ack) => {
      if (!rulesConfig) {
        ack?.({ ok: false });
        return;
      }
      db.rulesConfig = sanitizeRules(rulesConfig, db.rulesConfig);
      saveDb();
      broadcastSync();
      ack?.({ ok: true });
    });

    socket.on(
      "admin:save_bulk_questions",
      ({ sessionId, roundType, questions, replaceRound }, ack) => {
        if (!Array.isArray(questions)) {
          ack?.({ ok: false, error: "Data soal tidak valid." });
          return;
        }
        const targetSession = sessionId || "SESI_1";
        const targetRound = roundType || "ADU_CEPAT_V2";

        const existingMaxOrder = db.questions
          .filter((q) => q.sessionId === targetSession)
          .reduce((m, q) => Math.max(m, q.order || 0), 0);

        const baseOrder = replaceRound ? 1 : existingMaxOrder + 1;
        const created = [];

        questions.forEach((rawQ, idx) => {
          const text = String(rawQ?.text || "").trim();
          if (!text) return;

          const cleanOptions = Array.isArray(rawQ.options)
            ? rawQ.options
                .filter((o) => o && o.key && String(o.text || "").trim() !== "")
                .map((o) => ({ key: o.key, text: String(o.text).trim() }))
            : [];

          const correctOption =
            cleanOptions.length > 0 && rawQ.correctOption
              ? String(rawQ.correctOption).trim()
              : "";

          let resolvedAnswer = String(rawQ.answer || "").trim();
          if (!resolvedAnswer && correctOption) {
            const match = cleanOptions.find((o) => o.key === correctOption);
            resolvedAnswer = match
              ? `${match.key}. ${match.text}`
              : correctOption;
          }

          const validSubjects = new Set(["AGAMA", "UMUM", "PRODUKTIF"]);
          const cleanSubject = validSubjects.has(rawQ.subject)
            ? rawQ.subject
            : undefined;

          created.push({
            id: `q-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
            sessionId: targetSession,
            roundType: targetRound,
            ...(cleanSubject ? { subject: cleanSubject } : {}),
            order: baseOrder + created.length,
            text,
            answer: resolvedAnswer,
            options: cleanOptions,
            correctOption,
            mediaType: "NONE",
            mediaUrl: "",
            audioUrl: String(rawQ.audioUrl || "").trim(),
            notes: String(rawQ.notes || "").trim(),
          });
        });

        if (replaceRound) {
          db.questions = db.questions.filter(
            (q) =>
              !(q.sessionId === targetSession && q.roundType === targetRound)
          );
        }
        db.questions = [...db.questions, ...created];
        saveDb();
        broadcastSync();
        ack?.({ ok: true, count: created.length });
      }
    );

    socket.on("admin:save_tts_config", ({ ttsConfig }, ack) => {
      if (!ttsConfig) {
        ack?.({ ok: false });
        return;
      }
      db.ttsConfig = {
        ...db.ttsConfig,
        ...ttsConfig,
        speechRate: Number(ttsConfig.speechRate ?? db.ttsConfig.speechRate ?? 1),
      };
      saveDb();
      broadcastSync();
      ack?.({ ok: true });
    });

    socket.on("admin:setup_piper", async (_, ack) => {
      try {
        await setupPiperOffline();
        broadcastSync();
        ack?.({ ok: true });
      } catch (err) {
        console.error("Setup Piper gagal:", err);
        ack?.({
          ok: false,
          error:
            err?.message ||
            "Gagal mengunduh mesin suara Piper. Pastikan laptop sedang terhubung ke internet.",
        });
      }
    });

    socket.on(
      "admin:generate_question_audio",
      async ({ questionId, text, options, includeOptions }, ack) => {
        try {
          const targetQ = questionId
            ? db.questions.find((item) => item.id === questionId)
            : null;
          const qData = {
            text: text ?? targetQ?.text ?? "",
            options: options ?? targetQ?.options ?? [],
          };
          if (!String(qData.text).trim()) {
            ack?.({ ok: false, error: "Teks pertanyaan masih kosong." });
            return;
          }

          const useOpts =
            typeof includeOptions === "boolean"
              ? includeOptions
              : Boolean(db.ttsConfig?.includeOptionsInSpeech);
          const speechText = formatSpeechText(qData, useOpts);
          const fileName = `tts-${questionId || Date.now()}-${Date.now()}.wav`;
          const audioUrl = await generateAudioWithPiper(speechText, fileName);

          if (targetQ) {
            targetQ.audioUrl = audioUrl;
            saveDb();
            broadcastSync();
          }

          ack?.({ ok: true, audioUrl });
        } catch (err) {
          ack?.({
            ok: false,
            error: err?.message || "Gagal membuat suara soal.",
          });
        }
      }
    );

    socket.on(
      "admin:generate_all_audio",
      async ({ sessionId, includeOptions, onlyMissing }, ack) => {
        try {
          if (!getPiperPaths().ready) {
            ack?.({
              ok: false,
              error:
                "Mesin suara Piper belum terpasang. Klik tombol Pasang Mesin Suara Indonesia dulu.",
            });
            return;
          }

          const targets = db.questions.filter((q) => {
            if (sessionId && q.sessionId !== sessionId) return false;
            if (q.roundType === "ADU_CEPAT_V2") return false;
            if (onlyMissing && q.audioUrl) return false;
            return Boolean(q.text && q.text.trim());
          });

          const useOpts =
            typeof includeOptions === "boolean"
              ? includeOptions
              : Boolean(db.ttsConfig?.includeOptionsInSpeech);

          let done = 0;
          for (const q of targets) {
            socket.emit("admin:tts_progress", {
              done,
              total: targets.length,
              currentText: q.text.slice(0, 60),
            });
            const speechText = formatSpeechText(q, useOpts);
            const fileName = `tts-${q.id}-${Date.now()}.wav`;
            q.audioUrl = await generateAudioWithPiper(speechText, fileName);
            done += 1;
          }

          saveDb();
          broadcastSync();
          ack?.({ ok: true, count: done });
        } catch (err) {
          ack?.({
            ok: false,
            error: err?.message || "Gagal men-generate semua suara soal.",
          });
        }
      }
    );

    socket.on("admin:reset_tournament", (_, ack) => {
      const fresh = createInitialDb();
      db.sessions = fresh.sessions;
      db.tournament = fresh.tournament;
      db.live = fresh.live;
      undoStack.length = 0;
      firstBuzzTimestamp = null;
      saveDb();
      broadcastSync();
      ack?.({ ok: true });
    });
  });

  server.listen(port, hostname, () => {
    console.log("====================================================");
    console.log("  CERDAS CERMAT ARENA — LIVE SERVER SIAP");
    console.log(`  Mode: ${dev ? "DEVELOPMENT" : "PRODUCTION"}`);
    for (const u of getLanUrls()) {
      console.log(`  Akses LAN: ${u}`);
    }
    console.log("====================================================");
  });
}

startApp().catch((err) => {
  console.error("Gagal menyalakan server:", err);
  process.exit(1);
});
