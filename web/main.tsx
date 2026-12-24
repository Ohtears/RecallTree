import { useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, basename, grades, kinds } from './api.ts';
import type { ReviewState, Selection, Settings, Status } from './api.ts';
import { Path } from './Path.tsx';
import { Markdown, Source } from './Markdown.tsx';
import { Usage, UsageNotifications } from './Usage.tsx';
import './style.css';

const pages = {path:'Learning path',plan:'Weekly plan',review:'Daily review',usage:'Pi usage',settings:'Settings'} as const;
type Page = keyof typeof pages;
const indicators: Record<Page,string> = {path:'◇',plan:'▤',review:'◉',usage:'◔',settings:'⚙'};
function currentPage(): Page {
  const view = new URLSearchParams(location.search).get('view');
  return view && Object.hasOwn(pages,view) ? view as Page : 'path';
}

function App() {
  const [page,setPage] = useState<Page>(currentPage);
  const [status,setStatus] = useState<Status>();
  const [usageRevision,setUsageRevision] = useState(0);
  const [error,setError] = useState('');
  const refresh = useCallback(async () => {
    try { setStatus(await api<Status>('state')); setError(''); }
    catch (issue) { setError((issue as Error).message); }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 6000);
    const pop = () => setPage(currentPage());
    addEventListener('popstate',pop);
    return () => { clearInterval(timer); removeEventListener('popstate',pop); };
  },[refresh]);
  function navigate(value:Page) {
    history.pushState(null,'','?view=' + value);
    setPage(value);
  }
  return <div className="shell">
    <aside className="sidebar">
      <button className="brand" onClick={() => navigate('path')}><span className="mark" aria-hidden="true">⌘</span><span>RecallTree<small>STUDY WORKSPACE</small></span></button>
      <nav aria-label="Workspace">{(Object.keys(pages) as Page[]).map(value =>
        <button key={value} className={page === value ? 'active' : ''} aria-current={page === value ? 'page' : undefined} onClick={() => navigate(value)}>
          <span className="nav-icon" aria-hidden="true">{indicators[value]}</span>{pages[value]}
          {value === 'review' && !!status?.due && <span className="nav-count">{status.due}</span>}
        </button>)}</nav>
      <div className="sidebar-foot"><i className={error ? 'offline' : ''}/><span>Obsidian vault<small>{status ? status.noteCount + ' notes indexed' : 'Connecting…'}</small></span></div>
    </aside>
    <main>
      <header className="topbar"><span>Workspace <b>/</b> {pages[page]}</span><span className="local"><i/>On this device</span></header>
      {error && <div className="notice global" role="status">{error} <button onClick={refresh}>Retry</button></div>}
      {status?.indexStatus && <div className="notice global" role="status">{status.indexStatus}</div>}
      {!status && !error && <p className="empty">Loading your workspace…</p>}
      {status && page === 'path' && <Path status={status} refresh={refresh}/>}
      {status && page === 'plan' && <Plan status={status} refresh={refresh}/>}
      {status && page === 'review' && <Review status={status} refresh={refresh} choose={() => navigate('plan')}/>}
      {status && page === 'usage' && <Usage revision={usageRevision} timeZone={status.timeZone}/>}
      {status && page === 'settings' && <Preferences status={status} refresh={refresh}/>}
    </main>
    <UsageNotifications onUsage={setUsageRevision} openUsage={() => navigate('usage')}/>
  </div>;
}

function included(path:string, value:Selection) {
  const choices = [
    ...value.include.map(parent => ({parent,yes:true})),...value.exclude.map(parent => ({parent,yes:false})),
  ].filter(choice => choice.parent === path || path.startsWith(choice.parent + '/'));
  return choices.sort((a,b) => b.parent.length-a.parent.length || Number(a.yes)-Number(b.yes))[0]?.yes ?? false;
}
function toggle(path:string, value:Selection, on:boolean): Selection {
  const keep = (entry:string) => entry !== path && !entry.startsWith(path + '/');
  const next = {include:value.include.filter(keep),exclude:value.exclude.filter(keep)};
  if (included(path,next) !== on) (on ? next.include : next.exclude).push(path);
  return next;
}
function Plan({status,refresh}:{status:Status;refresh:()=>Promise<void>}) {
  const next = new URLSearchParams(location.search).get('week') === 'next';
  const [target,setTarget] = useState<'now'|'next'>(next ? 'next' : 'now');
  const [draft,setDraft] = useState<Selection>(next ? status.pending?.value ?? status.roots : status.roots);
  const [busy,setBusy] = useState(false);
  const [note,setNote] = useState('');
  const paths = useMemo(() => status.folders.filter(path => status.nodes.some(item => item.path.startsWith(path + '/'))), [status.folders,status.nodes]);
  const tree = useMemo(() => {
    const result = new Map<string,string[]>();
    for (const path of paths) {
      const parent = path.split('/').slice(0,-1).join('/');
      const list = result.get(parent) ?? [];
      list.push(path);
      result.set(parent,list);
    }
    return result;
  },[paths]);
  function branch(path:string) {
    const nested = tree.get(path);
    const checked = included(path,draft);
    const mixed = paths.some(child => child.startsWith(path+'/') && included(child,draft) !== checked);
    const input = <label className="folder-check" onClick={event => event.stopPropagation()}>
      <input type="checkbox" checked={checked} ref={node => { if (node) node.indeterminate = mixed; }}
        onChange={event => setDraft(value => toggle(path,value,event.target.checked))}/><span>{basename(path)}</span>
    </label>;
    return nested
      ? <details key={path} open={path.split('/').length<3}><summary>{input}</summary>{nested.map(branch)}</details>
      : <div className="folder-leaf" key={path}>{input}</div>;
  }
  function changeTarget(when:'now'|'next') {
    setTarget(when); setDraft(when === 'next' ? status.pending?.value ?? status.roots : status.roots); setNote('');
  }
  async function save() {
    setBusy(true); setNote('');
    try {
      await api('roots','PUT',{value:draft,when:target}); await refresh();
      setNote(target === 'next' ? 'Saved for the week of ' + status.nextMonday + '.' : 'Current subjects updated.');
    } catch (issue) { setNote((issue as Error).message); }
    finally { setBusy(false); }
  }
  return <section className="page narrow">
    <div className="page-heading"><div><h1>Weekly plan</h1><p>Choose the vault folders to include in your reviews.</p></div></div>
    <div className="surface plan-card">
      <div className="segmented" aria-label="Week">
        <button className={target === 'now' ? 'chosen' : ''} onClick={() => changeTarget('now')}>This week</button>
        <button className={target === 'next' ? 'chosen' : ''} onClick={() => changeTarget('next')}>Next week</button>
      </div>
      <div className="folder-tree">{tree.get('')?.map(branch) || <p>No subjects available yet.</p>}</div>
      <div className="form-actions"><span role="status">{note || (target === 'next' ? 'Starts ' + status.nextMonday : draft.include.length + ' selected roots')}</span><button className="primary" disabled={busy} onClick={save}>{target === 'next' ? 'Save for next week' : 'Apply now'}</button></div>
    </div>
  </section>;
}

function Review({status,refresh,choose}:{status:Status;refresh:()=>Promise<void>;choose:()=>void}) {
  const [session,setSession] = useState<ReviewState>();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [scratch,setScratch] = useState('');
  const [scratchOpen,setScratchOpen] = useState(false);
  const question = session?.question;
  useEffect(() => {
    const url = new URL(location.href);
    if (url.searchParams.get('start') !== '1') return;
    url.searchParams.delete('start');
    history.replaceState(null, '', url);
    void perform('review');
  }, []);
  async function perform(action:string, payload?:unknown) {
    if (busy) return;
    setBusy(true); setError('');
    try {
      setSession(await api<ReviewState>(action,'POST',payload));
      if (action !== 'reveal') { setScratch(''); void refresh(); }
    } catch (issue) { setError((issue as Error).message); }
    finally { setBusy(false); }
  }
  function reveal() { if (session && question) void perform('reveal',{id:session.id,question:question.id}); }
  function rate(grade:number) { if (session && question?.answer) void perform('rate',{id:session.id,question:question.id,grade}); }
  useEffect(() => {
    function shortcuts(event:KeyboardEvent) {
      if (event.ctrlKey || event.altKey || event.metaKey || event.repeat ||
        (event.target instanceof HTMLElement && (event.target.matches('input,textarea,select,button,a') || event.target.isContentEditable))) return;
      if (event.code === 'Space' && question && !question.answer) {event.preventDefault();reveal();}
      const grade = Number(event.key);
      if (question?.answer && grade >= 1 && grade <= 4) rate(grade);
    }
    addEventListener('keydown',shortcuts);
    return () => removeEventListener('keydown',shortcuts);
  });
  const retained = session?.reviews.filter(review => review.kind === 'recall' && review.rating >= 3).length ?? 0;
  const weak = session?.reviews.filter(review => review.kind === 'recall' && review.rating < 3).length ?? 0;
  return <section className="page narrow">
    <div className="page-heading"><div><h1>Daily review</h1><p>Recall the answer, then rate how well you remembered it.</p></div></div>
    {error && <p className="notice" role="alert">{error}</p>}
    <div className="surface quiz">
      {!session && <div className="quiz-empty"><h2>{status.due ? status.due + ' questions ready' : 'You’re caught up'}</h2>
        <p>{status.roots.include.length ? status.roots.include.map(basename).join(' · ') : 'Choose one or more subjects to start studying.'}</p>
        {status.roots.include.length ? <button className="primary" disabled={busy || !status.due} onClick={() => perform('review')}>{busy ? 'Loading…' : 'Start or resume review'}</button> :
          <button className="primary" onClick={choose}>Choose subjects</button>}</div>}
      {session && question && <>
        <div className="quiz-progress"><span className="pill">{kinds[question.kind]}</span><span>Question {session.position} of {session.size}</span></div>
        <progress value={session.position-1} max={session.size} aria-label="Review progress"/>
        <h2>{question.title}</h2><Markdown>{question.prompt}</Markdown>
        {!question.answer && <div className="form-actions quiz-actions">
          <button className="quiet" onClick={() => setScratchOpen(value => !value)}>{scratchOpen ? 'Hide scratchpad' : 'Open scratchpad'}</button>
          <button className="primary" disabled={busy} onClick={reveal}>Reveal answer <kbd>Space</kbd></button>
        </div>}
        {scratchOpen && <textarea aria-label="Scratchpad" placeholder="Write your answer here if helpful…" value={scratch} onChange={event => setScratch(event.target.value)} />}
        {question.answer && <div className="answer"><h3>Reference answer</h3><Markdown noteId={question.sources?.[0]?.noteId}>{question.answer}</Markdown>
          {question.sources?.map((source,index) => <details className="source" key={source.noteId+index}><summary>Source excerpt · {basename(source.path)}</summary>
            <Markdown noteId={source.noteId}>{source.evidence}</Markdown><Source path={source.path} vault={status.vault}/></details>)}
          <div className="grades" aria-label="Rate your recall">{grades.map((grade,index) => <button key={grade} disabled={busy} onClick={() => rate(index+1)}><kbd>{index+1}</kbd>{grade}</button>)}</div>
        </div>}
      </>}
      {session && !question && <div className="quiz-empty"><h2>{session.reviews.length ? 'Review complete' : 'No questions are due'}</h2>
        {session.reviews.length > 0 && <p>{retained} recalled · {weak} to revisit</p>}
        {session.message && <p role="status">{session.message}</p>}
        <div className="finish-actions">{session.canBonus && <button className="primary" disabled={busy} onClick={() => perform('bonus',{id:session.id})}>{busy ? 'Asking Pi…' : 'Try a bonus question'}</button>}
          {status.due > 0 && <button disabled={busy} onClick={() => perform('review')}>Continue review</button>}</div>
      </div>}
    </div>
  </section>;
}

type PiOptions = {models:{id:string;provider:string;name?:string}[]; defaultModel:{id:string;provider:string}|null};
function Preferences({status,refresh}:{status:Status;refresh:()=>Promise<void>}) {
  const [draft,setDraft] = useState<Settings>(status.settings);
  const [options,setOptions] = useState<PiOptions>();
  const [error,setError] = useState('');
  const [info,setInfo] = useState('');
  const [busy,setBusy] = useState(false);
  const modelKey = (model:Settings['model']) => model ? model.provider + '/' + model.id : '';
  const model = modelKey(draft.model);
  async function discover() {
    try {setOptions(await api<PiOptions>('models'));setError('');}
    catch (issue) {setError((issue as Error).message);}
  }
  useEffect(() => { void discover(); }, []);
  async function save(event:React.FormEvent) {
    event.preventDefault();setBusy(true);setInfo('');setError('');
    try {setDraft(await api<Settings>('settings','PUT',draft));await refresh();setInfo('Settings saved.');}
    catch (issue) {setError((issue as Error).message);}
    finally {setBusy(false);}
  }
  return <section className="page narrow">
    <div className="page-heading"><div><h1>Settings</h1><p>Set your reminder time, choose a Pi model, and control bonus questions.</p></div></div>
    <form className="settings" onSubmit={save}>
      <div className="surface settings-card">
        <h2>Daily reminder</h2>
        <label className="check"><input type="checkbox" checked={draft.reminders} onChange={event => setDraft({...draft,reminders:event.target.checked})}/> Enable desktop reminders</label>
        <div className="form-columns"><label className="field">Time ({status.timeZone})<input type="time" required value={draft.time} onChange={event => setDraft({...draft,time:event.target.value})}/></label>
          <label className="field">Questions per session<input type="number" min="1" max="30" required value={draft.limit || ''} onChange={event => setDraft({...draft,limit:Number(event.target.value)})}/></label></div>
      </div>
      <div className="surface settings-card"><h2>Pi model</h2>
        <label className="field">Model<select value={model} onChange={event => {
          const picked = options?.models.find(candidate => modelKey(candidate) === event.target.value);
          setDraft({...draft,model:picked ? {id:picked.id,provider:picked.provider} : null});
        }}><option value="">Pi default{options?.defaultModel ? ' · ' + modelKey(options.defaultModel) : ''}</option>
          {draft.model && !options?.models.some(candidate => modelKey(candidate) === model) && <option value={model}>{model}</option>}
          {options?.models.map(candidate => <option value={modelKey(candidate)} key={modelKey(candidate)}>{candidate.provider} / {candidate.name || candidate.id}</option>)}
        </select></label>
        <p className="muted">Pi processes excerpts from checked subjects. A hosted model sends those excerpts to its provider.</p>
        <button type="button" onClick={discover}>Refresh models</button>
      </div>
      <div className="surface settings-card"><h2>Optional bonus questions</h2>
        <p className="muted">Try one extra after successful recall. Bonus ratings have their own history.</p>
        {Object.keys(kinds).filter(key => key !== 'recall').map(key => <label className="check" key={key}>
          <input type="checkbox" checked={draft.bonus.includes(key)} onChange={event => setDraft({...draft,bonus:event.target.checked ? [...draft.bonus,key] : draft.bonus.filter(value => value !== key)})}/>{kinds[key]}
        </label>)}
      </div>
      <div className="surface settings-card"><h2>Vault</h2><p className="mono">{status.vault}</p>
        <p className="muted">{status.analyzed} notes analyzed by Pi · {status.noteCount} notes indexed</p>
        {status.analysis.message && <p role="status">{status.analysis.message}</p>}
        <button type="button" onClick={() => {
          void api<{status:string}>('reindex','POST').then(result => {setInfo(result.status || 'Vault refreshed.');void refresh();}).catch(issue => setError(issue.message));
        }}>Refresh vault</button>
      </div>
      <div className="form-actions"><span role="status">{error || info}</span><button className="primary" disabled={busy} type="submit">Save settings</button></div>
    </form>
  </section>;
}

createRoot(document.getElementById('root')!).render(<App/>);

