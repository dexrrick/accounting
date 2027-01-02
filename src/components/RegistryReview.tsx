import React from 'react';
import { compareExcerpts, type reviewQueue } from '../standards/registryReview';
import { defaultSourceVersioningManager } from '../standards/sourceVersioning';

type Entry = { id: string; hash: string; at: string; decision: string; note: string; url: string; excerpt: string };
const key = 'registry-review-notes-v1';
function readHistory(): Entry[] {
  const rows: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
  if (!Array.isArray(rows) || !rows.every(row => row && ['id','hash','at','decision','note','url','excerpt']
    .every(field => typeof row[field] === 'string'))) throw new Error('Invalid review log');
  return rows;
}

function ReviewForm({item}: {item: ReturnType<typeof reviewQueue>[number]}) {
  const {source, cycle, due, reason} = item;
  const [excerpt, setExcerpt] = React.useState('');
  const [note, setNote] = React.useState('');
  const [error, setError] = React.useState('');
  const [history, setHistory] = React.useState<Entry[] | null>(() => {
    try { return readHistory(); } catch { return null; }
  });
  const changes = compareExcerpts(source.sourceText, excerpt);
  const hash = defaultSourceVersioningManager.computeSourceHash(source);
  const save = (decision: string) => {
    try {
      const rows = [{id:source.id, hash, at:new Date().toISOString(), decision, note:note.trim(),
        url:source.officialSourceUrl, excerpt:excerpt.trim()}, ...readHistory()];
      localStorage.setItem(key,JSON.stringify(rows));
      setHistory(rows);
      setNote('');
      setError('');
    } catch { setError('Could not save the note. Check browser storage.'); }
  };
  return <div className="space-y-3 break-words">
    <h4 className="font-semibold">{source.documentTitle} · {source.paragraphOrSection}</h4>
    <p>{reason}. Registry date {source.lastVerifiedDate || 'unknown'} · {cycle} days · review by {due || 'unknown'}</p>
    <p>{source.sourceType.replaceAll('_',' ')} · {source.contentHash ? 'Local hash available' : 'No stored hash'}</p>
    <blockquote className="max-h-44 overflow-auto whitespace-pre-wrap border-l-2 pl-3">{source.sourceText}</blockquote>
    {/^https:\/\//i.test(source.officialSourceUrl) ?
      <a className="block underline" href={source.officialSourceUrl} target="_blank" rel="noreferrer">Open official source ↗</a>
      : <p>Official link unavailable. Defer until a source is available.</p>}
    <label className="block">Current official excerpt
      <textarea className="w-full rounded border bg-transparent p-2" rows={4} placeholder="Paste the corresponding passage from the official page" value={excerpt} onChange={e=>setExcerpt(e.target.value)} />
    </label>
    {excerpt.trim() && <div className="space-y-1" role="status">
      {changes.previous || changes.current ? <>
        <p>Different wording may reflect a summary. Check the effective date and legal effect.</p>
        <p>Registry · <del>{changes.previous || 'No text'}</del></p>
        <p>Official excerpt · <ins>{changes.current || 'No text'}</ins></p>
      </> : 'Wording matches after normalising whitespace. Confirm dates and scope.'}
    </div>}
    <label className="block">Reviewer and reason
      <input className="w-full rounded border bg-transparent p-2" value={note} onChange={e=>setNote(e.target.value)} />
    </label>
    <div className="flex flex-wrap gap-2">{['Approve','Reject','Defer'].map(action =>
      <button key={action} className="rounded border px-3 py-2 disabled:opacity-40"
        disabled={!history || !note.trim() || (action !== 'Defer' && (!excerpt.trim() || !/^https:\/\//i.test(source.officialSourceUrl)))}
        onClick={()=>save(action)}>{action}</button>)}</div>
    <p role="status">{history ? error : 'Review history unavailable. Saving disabled.'}</p>
    <h5 className="font-semibold">Local decision history</h5>
    {history?.filter(row=>row.id===source.id).map((row,i)=><details key={i}>
      <summary>{row.at} · {row.decision} {hash !== row.hash && '· Earlier version'}</summary>
      <p>{row.note}</p><p>{row.url}</p><blockquote>{row.excerpt}</blockquote>
    </details>)}
  </div>;
}

export function RegistryReview({queue}: {queue: ReturnType<typeof reviewQueue>}) {
  const [query,setQuery] = React.useState('');
  const [selected,setSelected] = React.useState('');
  const [upcoming,setUpcoming] = React.useState(false);
  const rows = queue.filter(item => item.upcoming === upcoming)
    .filter(({source,reason})=>[source.id, source.documentTitle,source.authorityName,reason]
    .join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const current = rows.find(row=>row.source.id===selected) ?? rows[0];
  return <section className="rounded-xl border p-4 space-y-3 text-xs text-slate-800 dark:text-slate-200">
    <h3 className="text-sm font-semibold">Source review queue · {rows.length} shown</h3>
    <p>Time-sensitive rules appear first. An elapsed interval alone does not mean the law changed. Dates can include registry defaults.</p>
    <p>Decisions stay in this browser. They do not change evidence, clear review flags or publish updates. Use the verified update workflow below for supported changes.</p>
    <label className="block"><input type="checkbox" checked={upcoming} onChange={e=>setUpcoming(e.target.checked)} /> Show upcoming priority checks instead (next 30 days)</label>
    <input type="search" aria-label="Filter source reviews" placeholder="Search by authority, provision or reason" className="w-full rounded border bg-transparent p-2" value={query} onChange={e=>setQuery(e.target.value)} />
    {current ? <>
      <select aria-label="Provision to review" className="w-full rounded border bg-workspace-panel p-2" value={current.source.id} onChange={e=>setSelected(e.target.value)}>
        {rows.map(({source,priority})=><option key={source.id} value={source.id}>{priority?'Priority · ':''}{source.id}</option>)}
      </select>
      <ReviewForm key={current.source.id + defaultSourceVersioningManager.computeSourceHash(current.source)} item={current}/>
    </> : <p>No matching provisions.</p>}
  </section>;
}
