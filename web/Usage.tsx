import { useEffect, useMemo, useState } from 'react';
import type { UsageRecord, usageDashboard, usageSince } from '../server/usage.ts';
import { api, basename, kinds } from './api.ts';
import './usage.css';

type UsageDashboard = ReturnType<typeof usageDashboard>;
type Notice = { id:number; count:number; tokens:number; latest:UsageRecord };
type Slice = { label:string; tokens:number };
const whole = new Intl.NumberFormat();
const compact = new Intl.NumberFormat(undefined,{notation:'compact',maximumFractionDigits:1});
const colors = ['#bce3ad','#7fcacc','#e6bb76','#a4a8ed','#e6939b','#9db2a6','#a2c6e8','#d3accc'];

function purposeLabel(purpose: UsageRecord['purpose']) {
  return purpose === 'path' ? 'Learning path' : 'Bonus · ' + (kinds[purpose] || purpose);
}

export function UsageNotifications({onUsage,openUsage}: {onUsage:(cursor:number)=>void;openUsage:()=>void}) {
  const [notices,setNotices] = useState<Notice[]>([]);
  useEffect(() => {
    let active = true;
    let after: number | undefined;
    let pollTimer: ReturnType<typeof setTimeout>;
    const expirations = new Set<ReturnType<typeof setTimeout>>();
    async function poll() {
      try {
        const result = await api<ReturnType<typeof usageSince>>('usage/live' + (after === undefined ? '' : '?after=' + after));
        if (!active) return;
        after = result.cursor;
        onUsage(after);
        const latest = result.items.at(-1);
        if (latest) {
          const notice = {id:latest.id,count:result.items.length,latest,
            tokens:result.items.reduce((sum,item) => sum + item.tokens,0)};
          setNotices(previous => [...previous.slice(-2),notice]);
          const expiry = setTimeout(() => {
            expirations.delete(expiry);
            setNotices(previous => previous.filter(item => item.id !== notice.id));
          }, 8500);
          expirations.add(expiry);
        }
      } catch {
        // Keep the cursor so the next successful poll can catch up.
      } finally {
        if (active) pollTimer = setTimeout(poll, 2000);
      }
    }
    void poll();
    return () => {
      active = false;
      clearTimeout(pollTimer);
      for (const expiry of expirations) clearTimeout(expiry);
    };
  }, [onUsage]);

  return <div className="usage-toasts" aria-live="polite">
    {notices.map(notice => <div key={notice.id} className="usage-toast">
      <button className="usage-toast-body" onClick={() => {setNotices([]); openUsage();}}>
        <strong>{whole.format(notice.tokens)} Pi tokens <span aria-hidden="true">↗</span></strong>
        <span>{notice.count === 1 ? notice.latest.model + ' · ' + purposeLabel(notice.latest.purpose) : notice.count + ' model responses'}</span>
      </button>
      <button className="quiet usage-dismiss" aria-label="Dismiss usage notification"
        onClick={() => setNotices(previous => previous.filter(item => item.id !== notice.id))}>×</button>
    </div>)}
  </div>;
}

function Pie({title,items}: {title:string;items:Slice[]}) {
  const positive = items.filter(item => item.tokens > 0);
  const slices = positive.length <= colors.length ? positive : [
    ...positive.slice(0, colors.length - 1),
    {label:'Other models',tokens:positive.slice(colors.length - 1).reduce((sum,item) => sum + item.tokens,0)},
  ];
  const total = slices.reduce((sum,item) => sum + item.tokens,0);
  let end = 0;
  const stops = slices.map((slice,index) => {
    const start = end;
    end += slice.tokens;
    return colors[index] + ' ' + (100 * start / total) + '% ' + (100 * end / total) + '%';
  });
  return <section className="surface usage-chart">
    <h2>{title}</h2>
    <div className="usage-ring" aria-hidden="true" style={total ? {backgroundImage:'conic-gradient(' + stops.join(',') + ')'} : undefined}>
      <div><strong>{compact.format(total)}</strong><small>tokens</small></div>
    </div>
    {total ? <ul className="usage-legend">
      {slices.map((slice,index) => <li key={slice.label}>
        <i style={{background:colors[index]}} aria-hidden="true" />
        <span title={slice.label}>{slice.label}</span>
        <b>{whole.format(slice.tokens)}</b>
      </li>)}
    </ul> : <p className="muted chart-empty">No tokens recorded in this period.</p>}
  </section>;
}

export function Usage({revision,timeZone}: {revision:number;timeZone:string}) {
  const [range,setRange] = useState<'7'|'30'|'all'>('30');
  const [offset,setOffset] = useState(0);
  const [dashboard,setDashboard] = useState<UsageDashboard>();
  const [error,setError] = useState('');
  const timestamp = useMemo(() => new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short',timeZone}),[timeZone]);
  useEffect(() => {
    let active = true;
    void api<UsageDashboard>('usage?range=' + range + '&offset=' + offset).then(result => {
      if (active) {setDashboard(result);setError('');}
    }).catch(issue => {if (active) setError(issue.message);});
    return () => {active = false;};
  }, [range,offset,revision]);

  const summary = dashboard?.summary;
  return <section className="page usage-page">
    <div className="page-heading"><div><h1>Pi usage</h1><p>See what used tokens and which model handled it.</p></div>
      <label className="field usage-range">Period<select value={range} onChange={event => {
        setRange(event.target.value as typeof range);setOffset(0);setDashboard(undefined);
      }}><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="all">All time</option></select></label>
    </div>
    {error && <p className="notice" role="alert">{error}</p>}
    {!dashboard && !error && <p className="empty" role="status">Loading Pi usage…</p>}
    {dashboard && summary && <>
      <div className="path-stats usage-summary">
        <div><small>Reported tokens</small><strong>{whole.format(summary.tokens)}</strong></div>
        <div><small>Model responses</small><strong>{whole.format(summary.requests)}</strong></div>
        <div><small>Cache reads</small><strong>{whole.format(summary.cacheRead)}</strong></div>
        <div><small>Models used</small><strong>{whole.format(summary.modelCount)}</strong></div>
      </div>
      <div className="usage-charts">
        <Pie title="By model" items={dashboard.models.map(item => ({label:item.provider + ' / ' + item.model,tokens:item.tokens}))}/>
        <Pie title="By purpose" items={dashboard.purposes.map(item => ({label:purposeLabel(item.purpose),tokens:item.tokens}))}/>
        <Pie title="By token type" items={[
          {label:'Input',tokens:summary.input},{label:'Output',tokens:summary.output},
          {label:'Cache read',tokens:summary.cacheRead},{label:'Cache write',tokens:summary.cacheWrite},
        ]}/>
      </div>
      <section className="surface usage-history">
        <div className="usage-history-heading"><h2>Activity</h2><small>{timeZone}</small></div>
        {dashboard.history.length ? <div className="usage-table-wrap">
          <table className="usage-table">
            <thead><tr><th>Time</th><th>Used for</th><th>Model</th><th>Input</th><th>Output</th><th>Cache read</th><th>Cache write</th><th>Total</th></tr></thead>
            <tbody>{dashboard.history.map(item => <tr key={item.id}>
              <td><time dateTime={new Date(item.recordedAt).toISOString()}>{timestamp.format(item.recordedAt)}</time></td>
              <td><strong>{purposeLabel(item.purpose)}</strong><small title={item.subject}>{basename(item.subject)}</small>
                {(item.stopReason === 'error' || item.stopReason === 'aborted' || item.stopReason === 'length') && <small className="usage-outcome">{item.stopReason === 'length' ? 'Output limit reached' : item.stopReason === 'aborted' ? 'Interrupted' : 'Provider error'}</small>}
              </td>
              <td><strong>{item.model}</strong><small>{item.provider}</small>{item.requestedModel !== item.model && <small>Requested {item.requestedModel}</small>}</td>
              <td>{whole.format(item.input)}</td><td>{whole.format(item.output)}</td><td>{whole.format(item.cacheRead)}</td><td>{whole.format(item.cacheWrite)}</td>
              <td><strong>{whole.format(item.tokens)}</strong></td>
            </tr>)}</tbody>
          </table>
        </div> : <p className="empty">{range === 'all' ? 'Usage will appear after Pi reports tokens for a learning path or bonus question.' : 'No activity in this period.'}</p>}
        {summary.requests > dashboard.pageSize && <div className="usage-pagination">
          <button disabled={offset === 0} onClick={() => setOffset(value => Math.max(0,value - dashboard.pageSize))}>Newer</button>
          <span>{offset + 1}–{Math.min(offset + dashboard.pageSize,summary.requests)} of {whole.format(summary.requests)}</span>
          <button disabled={offset + dashboard.pageSize >= summary.requests} onClick={() => setOffset(value => value + dashboard.pageSize)}>Older</button>
        </div>}
      </section>
      <p className="muted usage-footnote">Counts come from Pi’s provider reports. Tracking starts with this update.</p>
    </>}
  </section>;
}
