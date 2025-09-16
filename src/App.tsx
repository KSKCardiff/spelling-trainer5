import React, { useEffect, useMemo, useRef, useState } from "react";

/**
 * 11+ Spelling Trainer – React + Vite + Tailwind
 * Updates per request:
 *  - Progress table no longer displays words (prevents peeking)
 *  - No auto-advance; student must click "Next Question" after answering
 *  - British accent enforced (en‑GB TTS preference)
 */

type WordItem = { word: string; trick?: string };
type Mastery = { correct: number; wrong: number; streak: number; lastSeen: number };
type Mode = "DICTATION" | "MCQ" | "ADAPTIVE";

const STORAGE_KEYS = {
  WORDS: "spelling_trainer_words_v1",
  MASTERY: "spelling_trainer_mastery_v1",
  SETTINGS: "spelling_trainer_settings_v1",
} as const;

function normaliseWord(w: string) { return w.trim().toLowerCase(); }

function parseWordLines(text: string): WordItem[] {
  return text
    .split(/\n|,|;|\t/g)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const [w, ...rest] = line.split(":");
      const trick = rest.join(":").trim();
      return { word: w.trim(), trick: trick || undefined };
    })
    .filter((x) => x.word.length > 0);
}

// simple distractor generator
function generateDistractors(answer: string, n = 3): string[] {
  const variants = new Set<string>();
  const letters = answer.split("");

  // swap adjacent
  for (let i = 0; i < letters.length - 1; i++) {
    const arr = [...letters]; [arr[i], arr[i+1]] = [arr[i+1], arr[i]]; variants.add(arr.join(""));
  }
  // drop one
  for (let i = 0; i < letters.length; i++) {
    const arr = [...letters]; arr.splice(i, 1); variants.add(arr.join(""));
  }
  // double consonant
  const consonants = "bcdfghjklmnpqrstvwxyz".split("");
  for (let i = 0; i < letters.length; i++) {
    if (consonants.includes(letters[i].toLowerCase())) {
      const arr = [...letters]; arr.splice(i, 0, letters[i]); variants.add(arr.join(""));
    }
  }
  // vowel confusion
  const vowelMap: Record<string, string[]> = { a:["e","o"], e:["a","i"], i:["e","y"], o:["u","a"], u:["o","a"] };
  for (let i = 0; i < letters.length; i++) {
    const ch = letters[i].toLowerCase();
    if (vowelMap[ch]) for (const repl of vowelMap[ch]) {
      const arr = [...letters]; arr[i] = letters[i] === ch ? repl : repl.toUpperCase(); variants.add(arr.join(""));
    }
  }

  const options = Array.from(variants).filter(v => normaliseWord(v) !== normaliseWord(answer));
  for (let i = options.length - 1; i > 0; i--) { const j = Math.floor(Math.random()*(i+1)); [options[i], options[j]] = [options[j], options[i]]; }
  return options.slice(0, n);
}

function chooseWeighted<T>(items: T[], weights: number[]): T {
  const total = weights.reduce((a,b)=>a+b,0); const r = Math.random()*total; let s=0;
  for (let i=0;i<items.length;i++){ s+=weights[i]; if(r<=s) return items[i]; }
  return items[items.length-1];
}

const MOTIVATION = [
  "Great focus, Yetkin!",
  "Nice try — keep going, Yetkin!",
  "Brilliant effort, Yetkin!",
  "You’re getting faster!",
  "That was sharp!",
  "Proud of your progress, Yetkin!",
  "Super work!",
  "You’re levelling up!",
];
function pickMotivation(ok:boolean){ 
  if(ok) return MOTIVATION[Math.floor(Math.random()*MOTIVATION.length)];
  const m = ["Almost there — try again!","Close! Look at the trick and retry.","Good effort — one more go!"];
  return m[Math.floor(Math.random()*m.length)];
}

// TTS: prefer British English
function speak(text: string, voiceName?: string, rate = 0.9) {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = "en-GB";
  const voices = window.speechSynthesis.getVoices();
  if (voiceName) {
    const named = voices.find(v=>v.name===voiceName); if(named) utter.voice = named;
  }
  if (!utter.voice) {
    const gb = voices.filter(v=>v.lang && v.lang.toLowerCase().startsWith("en-gb"));
    if (gb.length) utter.voice = gb[0];
  }
  if (!utter.voice) {
    const ukByName = voices.find(v=>/uk|gb|british/i.test(v.name)); if(ukByName) utter.voice = ukByName;
  }
  if (!utter.voice) {
    const anyEn = voices.find(v=>v.lang && v.lang.toLowerCase().startsWith("en")); if(anyEn) utter.voice = anyEn;
  }
  utter.rate = rate;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utter);
}

export default function App(){
  const [words, setWords] = useState<WordItem[]>(()=>{
    const raw = localStorage.getItem(STORAGE_KEYS.WORDS);
    return raw ? JSON.parse(raw) as WordItem[] : [];
  });
  const [mastery, setMastery] = useState<Record<string, Mastery>>(()=>{
    const raw = localStorage.getItem(STORAGE_KEYS.MASTERY);
    return raw ? JSON.parse(raw) as Record<string, Mastery> : {};
  });
  const [mode, setMode] = useState<Mode>(()=>{
    const raw = localStorage.getItem(STORAGE_KEYS.SETTINGS);
    if(raw){ try{ return (JSON.parse(raw).mode as Mode) }catch{} }
    return "ADAPTIVE";
  });

  const [current, setCurrent] = useState<WordItem|null>(null);
  const [mcqOptions, setMcqOptions] = useState<string[]>([]);
  const [input, setInput] = useState("");
  const [feedback, setFeedback] = useState<{ok:boolean; message:string}|null>(null);
  const [showTrick, setShowTrick] = useState(false);
  const [voiceReady, setVoiceReady] = useState(false);
  const [answered, setAnswered] = useState(false);

  const correctRef = useRef(0);
  const totalRef = useRef(0);

  useEffect(()=>{
    const onVoices = ()=>setVoiceReady(true);
    if(typeof window!=="undefined" && "speechSynthesis" in window){
      window.speechSynthesis.onvoiceschanged = onVoices;
      setVoiceReady(true);
    }
    return ()=>{
      if(typeof window!=="undefined" && "speechSynthesis" in window){
        (window.speechSynthesis as any).onvoiceschanged = null;
      }
    }
  },[]);

  useEffect(()=>{ localStorage.setItem(STORAGE_KEYS.WORDS, JSON.stringify(words)); },[words]);
  useEffect(()=>{ localStorage.setItem(STORAGE_KEYS.MASTERY, JSON.stringify(mastery)); },[mastery]);
  useEffect(()=>{ localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify({mode})); },[mode]);

  const accuracy = useMemo(()=>{
    const total = Object.values(mastery).reduce((a,m)=>a+m.correct+m.wrong,0);
    const correct = Object.values(mastery).reduce((a,m)=>a+m.correct,0);
    return total>0 ? Math.round((correct/total)*100) : 0;
  },[mastery]);

  function upsertMastery(word: string, ok: boolean){
    const key = normaliseWord(word);
    setMastery(prev=>{
      const m = prev[key] || {correct:0, wrong:0, streak:0, lastSeen:0};
      const next: Mastery = {
        correct: m.correct + (ok?1:0),
        wrong: m.wrong + (ok?0:1),
        streak: ok ? m.streak+1 : 0,
        lastSeen: Date.now(),
      };
      return {...prev, [key]: next};
    });
  }

  function nextWord(){
    setShowTrick(false);
    setFeedback(null);
    setInput("");
    setAnswered(false);

    if(words.length===0){ setCurrent(null); return; }

    if(mode==="ADAPTIVE"){
      const items = [...words];
      const weights = items.map((w)=>{
        const key = normaliseWord(w.word);
        const m = mastery[key] || {correct:0, wrong:0, streak:0, lastSeen:0};
        const wrongBias = 1 + m.wrong*2;
        const streakPenalty = Math.max(0.5, 2 - m.streak*0.3);
        const timeFactor = Math.min(2, 1 + (Date.now() - (m.lastSeen||0))/(1000*60*60));
        return wrongBias*streakPenalty*timeFactor;
      });
      const chosen = chooseWeighted(items, weights);
      setCurrent(chosen);
      const willMcq = Math.random() < 0.5;
      setMode(willMcq? "MCQ" : "DICTATION");
      prepareQuestion(chosen, willMcq);
      return;
    }

    const idx = Math.floor(Math.random()*words.length);
    const chosen = words[idx];
    setCurrent(chosen);
    prepareQuestion(chosen, mode==="MCQ");
  }

  function prepareQuestion(item: WordItem, makeMcq: boolean){
    setTimeout(()=>speak(item.word), 100);
    if(makeMcq || mode==="MCQ"){
      const distractors = generateDistractors(item.word, 3);
      const options = [item.word, ...distractors];
      for (let i = options.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random()*(i+1));
        [options[i], options[j]] = [options[j], options[i]];
      }
      setMcqOptions(options);
    } else {
      setMcqOptions([]);
    }
  }

  function handleConfirm(answer?: string){
    if(!current) return;
    const userAnswer = typeof answer === "string" ? answer : input;
    const ok = normaliseWord(userAnswer) === normaliseWord(current.word);
    upsertMastery(current.word, ok);
    totalRef.current += 1;
    if(ok) correctRef.current += 1;

    setFeedback({ok, message: pickMotivation(ok)});
    if(!ok) setShowTrick(true);
    setAnswered(true);
  }

  function resetProgress(){
    if(!confirm("Clear all progress?")) return;
    setMastery({});
    correctRef.current = 0;
    totalRef.current = 0;
  }

  function importList(text: string){
    const list = parseWordLines(text);
    if(list.length===0) return;
    const map = new Map<string, WordItem>();
    [...words, ...list].forEach(w=>map.set(normaliseWord(w.word), w));
    setWords(Array.from(map.values()));
  }

  function exportList(){
    const lines = words.map(w => w.trick ? `${w.word}: ${w.trick}` : w.word);
    const blob = new Blob([lines.join("\\n")], {type:"text/plain;charset=utf-8"});
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href=url; a.download="spelling_words.txt"; a.click();
    URL.revokeObjectURL(url);
  }

  useEffect(()=>{
    if(words.length>0 && !current){ nextWord(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800 p-4 md:p-8">
      <div className="max-w-6xl mx-auto grid grid-cols-1 md:grid-cols-5 gap-6">
        <aside className="md:col-span-2 bg-white rounded-2xl shadow p-4 md:p-6">
          <h2 className="text-xl font-semibold mb-3">Word List & Settings</h2>
          <p className="text-sm text-slate-600 mb-2">
            Paste words (one per line). Optionally add a mnemonic after a colon. Example:{" "}
            <span className="font-mono">necessary: one collar, two sleeves</span>
          </p>
          <textarea
            className="w-full h-32 p-3 border rounded-xl focus:outline-none focus:ring"
            placeholder={"accommodate: two Cs, two Ms\nembarrass: two Rs, two Ss\npronunciation\nweird\nalthough"}
            onBlur={(e)=>importList(e.target.value)}
          />
          <div className="flex flex-wrap gap-2 mt-3">
            <button className="px-3 py-2 rounded-xl bg-slate-900 text-white hover:opacity-90"
              onClick={()=>{
                const sample = `necessary: one collar (c), two sleeves (s s)
accommodate: two Cs, two Ms
definitely: think 'finite'
separate: a rat in separate
pronunciation
embarrass: two Rs, two Ss`;
                importList(sample);
              }}>Load sample</button>
            <button className="px-3 py-2 rounded-xl bg-slate-200 hover:bg-slate-300" onClick={exportList}>Export list</button>
            <button className="px-3 py-2 rounded-xl bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100" onClick={resetProgress}>Clear progress</button>
          </div>

          <div className="mt-6">
            <label className="block text-sm font-medium mb-1">Mode</label>
            <div className="flex gap-2">
              {(["ADAPTIVE","DICTATION","MCQ"] as Mode[]).map((m)=>(
                <button key={m} onClick={()=>setMode(m)}
                  className={`px-3 py-2 rounded-xl border ${mode===m? "bg-emerald-600 text-white border-emerald-700":"bg-white text-slate-700 border-slate-300 hover:bg-slate-100"}`}>
                  {m==="ADAPTIVE"?"Adaptive": m==="DICTATION"?"Dictation":"MCQ"}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-6 grid grid-cols-2 gap-3 text-sm">
            <div className="p-3 rounded-xl bg-slate-100">
              <div className="text-slate-500">Words</div>
              <div className="text-2xl font-semibold">{words.length}</div>
            </div>
            <div className="p-3 rounded-xl bg-slate-100">
              <div className="text-slate-500">Accuracy</div>
              <div className="text-2xl font-semibold">{accuracy}%</div>
            </div>
          </div>

          <div className="mt-4">
            <h3 className="font-semibold mb-2">Your list</h3>
            <ul className="max-h-40 overflow-auto text-sm border rounded-xl p-2">
              {words.length===0 && <li className="text-slate-500">(empty)</li>}
              {words.map((w)=>(
                <li key={w.word} className="flex items-center justify-between py-1">
                  <span>{w.word}{w.trick && <span className="text-slate-500"> — {w.trick}</span>}</span>
                  <button className="text-rose-600 hover:underline" onClick={()=>setWords(prev=>prev.filter(x=>x.word!==w.word))}>remove</button>
                </li>
              ))}
            </ul>
          </div>
        </aside>

        <main className="md:col-span-3 bg-white rounded-2xl shadow p-4 md:p-8 flex flex-col">
          <div className="flex items-center justify-between gap-3">
            <h1 className="text-2xl md:text-3xl font-bold">11+ Spelling Trainer</h1>
            <button
              className="px-4 py-2 rounded-xl bg-emerald-600 text-white hover:opacity-90 disabled:opacity-50"
              onClick={nextWord}
              disabled={current !== null && !answered}
            >
              {current === null ? "Start" : "Next Question"}
            </button>
          </div>
          <p className="text-slate-600 mt-1">
            Hi <span className="font-semibold">Yetkin</span>! I will read a word aloud. Listen carefully and answer below.
          </p>

          <div className="mt-6 flex items-center gap-3">
            <button
              className="px-4 py-3 rounded-2xl bg-slate-900 text-white hover:opacity-90 disabled:opacity-50"
              disabled={!current}
              onClick={()=> current && speak(current.word)}
              title="Play word"
            >▶️ Play again</button>
            {current && <div className="text-sm text-slate-500">(Make sure your sound is on{voiceReady?\"\":\", TTS not available\"}.)</div>}
          </div>

          <div className="mt-6 flex-1">
            {!current && (
              <div className="text-slate-500">Add words on the left and press <span className="font-semibold">Start</span>.</div>
            )}

            {current && mode!=="MCQ" && (
              <div>
                <label className="block text-sm text-slate-600 mb-2">Type the word you heard:</label>
                <input
                  autoFocus
                  className="w-full md:w-2/3 p-3 border rounded-xl focus:outline-none focus:ring"
                  value={input}
                  onChange={(e)=>setInput(e.target.value)}
                  onKeyDown={(e)=> e.key==="Enter" && handleConfirm()}
                  placeholder="Type here"
                />
                <div className="mt-3 flex gap-2">
                  <button className="px-4 py-2 rounded-xl bg-emerald-600 text-white hover:opacity-90" onClick={()=>handleConfirm()}>Confirm</button>
                  <button className="px-4 py-2 rounded-xl bg-slate-200 hover:bg-slate-300" onClick={()=>setInput(\"\")}>Clear</button>
                </div>
              </div>
            )}

            {current && mode==="MCQ" && (
              <div>
                <div className="text-sm text-slate-600 mb-2">Choose the correct spelling:</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-xl">
                  {mcqOptions.map((opt)=>(
                    <button key={opt} className="px-4 py-3 rounded-2xl border bg-white hover:bg-slate-50 text-left" onClick={()=>handleConfirm(opt)}>{opt}</button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {feedback && current && (
            <div className={`mt-4 p-4 rounded-2xl border ${feedback.ok? "bg-emerald-50 border-emerald-200 text-emerald-800" : "bg-rose-50 border-rose-200 text-rose-800"}`}>
              <div className="font-semibold mb-1">{feedback.ok? "Correct!" : "Not quite."}</div>
              <div>{feedback.message}</div>
              {!feedback.ok && (
                <div className="mt-2 text-sm">
                  Correct spelling: <span className="font-semibold">{current.word}</span>
                  {current.trick && <><span className="mx-1">•</span>Trick: <span className="italic">{current.trick}</span></>}
                </div>
              )}
            </div>
          )}

          <div className="mt-8">
            <h3 className="font-semibold mb-2">Progress (auto‑saves)</h3>
            <div className="overflow-auto border rounded-xl">
              <table className="min-w-full text-sm">
                <thead className="bg-slate-100">
                  <tr>
                    <th className="text-left p-2">Correct</th>
                    <th className="text-left p-2">Wrong</th>
                    <th className="text-left p-2">Streak</th>
                    <th className="text-left p-2">Last seen</th>
                  </tr>
                </thead>
                <tbody>
                  {words.map((w)=>{
                    const m = mastery[normaliseWord(w.word)] || {correct:0, wrong:0, streak:0, lastSeen:0};
                    return (
                      <tr key={w.word} className="odd:bg-white even:bg-slate-50">
                        <td className="p-2">{m.correct}</td>
                        <td className="p-2">{m.wrong}</td>
                        <td className="p-2">{m.streak}</td>
                        <td className="p-2">{m.lastSeen ? new Date(m.lastSeen).toLocaleString() : "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </main>
      </div>

      <div className="max-w-6xl mx-auto mt-6 text-xs text-slate-500">
        Tip: add mnemonics after a colon (e.g., <span className="font-mono">separate: there’s a RAT in separate</span>).
        The app will show it after mistakes and repeat hard words more often.
      </div>
    </div>
  );
}
