import { useEffect, useMemo, useState } from 'react';
import { Background, Controls, Handle, Position, ReactFlow, useEdgesState, useNodesState, useReactFlow, ReactFlowProvider } from '@xyflow/react';
import type { Edge as FlowEdge, Node as FlowNode, NodeProps } from '@xyflow/react';
import ELK from 'elkjs/lib/elk-api.js';
import workerUrl from 'elkjs/lib/elk-worker.min.js?url';
import { api, basename, grades, shortDate } from './api.ts';
import type { Detail, Edge, Node, Status } from './api.ts';
import { Markdown, Source } from './Markdown.tsx';
import '@xyflow/react/dist/style.css';

const elk = new ELK({ workerUrl, workerFactory: () => new Worker(workerUrl) });
type StudyData = { label:string; status:string; date?:string };
type StudyNode = FlowNode<StudyData, 'study'>;
function statusClass(status: string) { return status.toLowerCase(); }
function StudyTile({data, selected}: NodeProps<StudyNode>) {
  return <div className={'study-node ' + statusClass(data.status) + (selected ? ' focused' : '')}>
    <Handle type="target" position={Position.Left} />
    <div title={data.label} className="tile-name">{data.label}</div>
    <div className="tile-status"><i />{data.status}{data.date && <span> · {data.date}</span>}</div>
    <Handle type="source" position={Position.Right} />
  </div>;
}
const nodeTypes = {study: StudyTile};
const slug = (id: string) => 'folder:' + id;

function initialLayout(vertices: StudyNode[], wires: FlowEdge[]) {
  const tiers = new Map<string, number>();
  const pending = new Set(vertices.map(node => node.id));
  const hierarchical = wires.filter(wire => !wire.style?.strokeDasharray);
  while (pending.size) {
    let progressed = false;
    for (const id of pending) {
      const parents = hierarchical.filter(wire => wire.target === id).map(wire => wire.source);
      if (parents.some(parent => pending.has(parent))) continue;
      tiers.set(id, Math.max(-1, ...parents.map(parent => tiers.get(parent) ?? 0)) + 1);
      pending.delete(id);
      progressed = true;
    }
    if (!progressed) break;
  }
  const rows = new Map<number, number>();
  return vertices.map(node => {
    const column = tiers.get(node.id) ?? 1;
    const row = rows.get(column) ?? 0;
    rows.set(column, row + 1);
    return {...node,position:{x: column * 290,y: row * 87}};
  });
}

function MappedGraph({status, items, root, onPick}: {status:Status;items:Node[];root:string;onPick:(id:string)=>void}) {
  const [nodes, setNodes, onNodesChange] = useNodesState<StudyNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>([]);
  const [issue, setIssue] = useState('');
  const flow = useReactFlow();
  const structural = useMemo(() => {
    const ids = new Set(items.map(item => item.id));
    const adjacency = status.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target));
    const vertices: StudyNode[] = items.map(item => ({id:item.id,type:'study',position:{x:0,y:0},
      data:{label:item.label,status:item.status,date:item.status === 'Retained' && item.due ? shortDate(item.due, status.timeZone) : ''}}));
    const wires: FlowEdge[] = adjacency.map(edge => ({
      id:edge.kind + edge.source + edge.target,source:edge.source,target:edge.target,type:'smoothstep',
      ...(edge.kind === 'prerequisite' ? {markerEnd:{type:'arrowclosed',color:'#b9ad84'}} : {}),
      style:{stroke:edge.kind==='prerequisite' ? '#b9ad84' : '#5c716e',strokeDasharray:edge.kind === 'related' ? '5 5' : undefined},
    }));
    const rootId = slug(root);
    vertices.push({id:rootId,type:'study',position:{x:0,y:0},data:{label:basename(root),status:'Subject'}});
    const grouping = new Set<string>();
    for (const item of items) {
      if (adjacency.some(edge => edge.kind === 'prerequisite' && edge.target === item.id)) continue;
      const folder = item.path.split('/').slice(0,-1).join('/');
      const branch = folder === root ? root : folder.split('/').slice(0,root.split('/').length + 1).join('/');
      if (branch !== root && !grouping.has(branch)) {
        grouping.add(branch);
        vertices.push({id:slug(branch),type:'study',position:{x:0,y:0},data:{label:basename(branch),status:'Branch'}});
        wires.push({id:rootId+branch,source:rootId,target:slug(branch),type:'smoothstep'});
      }
      const overview = item.noteId + ':overview';
      const parent = item.id === overview || !ids.has(overview) ? slug(branch) : overview;
      wires.push({id:parent+item.id,source:parent,target:item.id,type:'smoothstep'});
    }
    return {vertices,wires};
  }, [items,root,status.edges,status.timeZone]);
  const layoutKey = JSON.stringify(structural.vertices.map(n => [n.id,n.data.label])) + JSON.stringify(structural.wires);
  const studyStatus = JSON.stringify(structural.vertices.map(node => node.data));
  useEffect(() => {
    let current = true;
    const {vertices,wires} = structural;
    setNodes(initialLayout(vertices,wires));
    setEdges(wires);
    void elk.layout({
      id:'root',
      layoutOptions:{'elk.algorithm':'layered','elk.direction':'RIGHT','elk.spacing.nodeNode':'22','elk.layered.spacing.nodeNodeBetweenLayers':'100'},
      children:vertices.map(node => ({id:node.id,width:196,height:67})),
      edges:wires.filter(wire => !wire.style?.strokeDasharray).map(wire => ({id:wire.id,sources:[wire.source],targets:[wire.target]})),
    }).then(layout => {
      if (!current) return;
      const positions = new Map(layout.children?.map(child => [child.id, {x:child.x || 0,y:child.y || 0}]));
      setNodes(vertices.map(node => ({...node,position:positions.get(node.id) || {x:0,y:0}})));
      setEdges(wires);
      setIssue('');
      window.requestAnimationFrame(() => { void flow.fitView({padding:0.16,minZoom:0.1,maxZoom:0.95,duration:280}); });
    }).catch(() => { if (current) setIssue('The graph is using its basic layout.'); });
    return () => { current = false; };
  }, [layoutKey, setNodes, setEdges, flow]);
  useEffect(() => {
    const data = new Map(structural.vertices.map(node => [node.id,node.data]));
    setNodes(previous => previous.map(node => ({...node,data:data.get(node.id) || node.data})));
  }, [studyStatus, setNodes]);
  return <>{issue && <p className="notice">{issue}</p>}
    <ReactFlow nodes={nodes} edges={edges} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
      nodeTypes={nodeTypes} minZoom={0.09} maxZoom={2} nodesConnectable={false} colorMode="dark" fitView
      onNodeClick={(_, node) => { if (!node.id.startsWith('folder:')) onPick(node.id); }}>
      <Background color="#253633" gap={24} size={1} /><Controls showInteractive={false} />
    </ReactFlow></>;
}

export function Path({status,refresh}: {status:Status;refresh:()=>Promise<void>}) {
  const visibleFolders = status.folders.filter(folder => status.nodes.some(node => node.path.startsWith(folder + '/')));
  const [root,setRoot] = useState('');
  const [pick,setPick] = useState('');
  const [query,setQuery] = useState('');
  const [detail,setDetail] = useState<Detail>();
  const [related,setRelated] = useState('');
  const [kind,setKind] = useState<Edge['kind']>('prerequisite');
  const [issue,setIssue] = useState('');
  const active = root || status.roots.include.find(folder => visibleFolders.includes(folder)) ||
    (visibleFolders.includes(status.preferredSubject) ? status.preferredSubject : visibleFolders[0]) || '';
  const items = useMemo(() => status.nodes.filter(node => active && node.path.startsWith(active + '/')), [status.nodes,active]);
  const selected = items.find(item => item.id === pick);
  const matches = items.filter(item => (item.label + ' ' + item.path).toLowerCase().includes(query.toLowerCase()));
  useEffect(() => {
    let pending = true;
    setDetail(undefined);
    if (selected) void api<Detail>('concepts/' + encodeURIComponent(selected.id)).then(value => {
      if (pending) setDetail(value);
    }).catch(error => { if (pending) setIssue(error.message); });
    return () => { pending = false; };
  }, [selected?.id,selected?.status,selected?.due]);
  function pin(source:string,target:string,relation:string,remove:boolean) {
    setIssue('');
    void api('edge','PUT',{source,target,kind:relation,remove}).then(refresh).catch(error => setIssue(error.message));
  }
  function merge() {
    if (!selected || !related || !window.confirm('Merge the selected concept into the linked concept? Its review history will move with it.')) return;
    void api('merge','POST',{source:selected.id,target:related}).then(async () => {
      await refresh();
      setPick(items.some(item => item.id === related) ? related : '');
      setRelated('');
    }).catch(error => setIssue(error.message));
  }
  return <section className="page path-page">
    <div className="page-heading"><div><h1>Learning path</h1><p>Explore how the concepts in your vault fit together.</p></div>
      <label className="field compact">Subject<select value={active} onChange={event => {setRoot(event.target.value);setPick('');setQuery('');}}>
        {!visibleFolders.length && <option value="">No subjects found</option>}
        {visibleFolders.map(folder => <option key={folder} value={folder}>{folder.split('/').join(' / ')}</option>)}
      </select></label>
    </div>
    <div className="path-stats">
      <div><small>Concepts</small><strong>{items.length}</strong></div>
      <div><small>Explored</small><strong>{items.filter(node => node.reviewed).length}</strong></div>
      <div><small>Retained</small><strong>{items.filter(node => node.status==='Retained').length}</strong></div>
      <div><small>Due or weak</small><strong>{items.filter(node => node.status==='Due' || node.status==='Weak').length}</strong></div>
    </div>
    <div className={'graph-grid' + (selected ? ' with-detail' : '')}>
      <div className="surface graph-card">
        <div className="graph-bar">
          <div className="graph-title"><strong>{basename(active) || 'Your vault'}</strong><span>{items.length} concepts</span></div>
          <div className="graph-search">
            <input aria-label="Find a concept in this subject" placeholder="Find a concept…" value={query} onChange={event => setQuery(event.target.value)} />
            {query && <div className="search-results">{matches.length ? matches.slice(0,50).map(item =>
              <button key={item.id} onClick={() => {setPick(item.id);setQuery('');}}>{item.label}</button>) : <span>No matching concepts</span>}</div>}
          </div>
        </div>
        <div className="graph-canvas">{items.length ? <ReactFlowProvider><MappedGraph status={status} items={items} root={active} onPick={setPick}/></ReactFlowProvider> : <p className="empty">Add a Markdown note to a vault folder to begin.</p>}</div>
        <div className="legend">{['Retained','Due','Weak','Unexplored','Locked'].map(value => <span className={statusClass(value)} key={value}><i />{value}</span>)}<span className="edge-key">→ Prerequisite</span></div>
      </div>
      {selected && <aside className="surface concept-detail">
        <button className="quiet close" aria-label="Close concept details" onClick={() => setPick('')}>×</button>
        <p className={'pill ' + statusClass(selected.status)}>{selected.status}</p>
        <h2>{selected.label}</h2>
        <Source vault={status.vault} path={selected.path}/>
        {selected.due && <p className="muted">Next check {shortDate(selected.due, status.timeZone)}</p>}
        {detail && <><Markdown noteId={detail.note_id}>{detail.evidence}</Markdown>
          {!!detail.history.length && <div className="history"><h3>Recent reviews</h3>{detail.history.slice(0,6).map((review,index) =>
            <div key={index}><span>{grades[review.rating-1]}{review.kind !== 'recall' && ' · bonus'}</span><span>{shortDate(review.created, status.timeZone)}</span></div>)}</div>}</>}
        <div className="connection-edit"><h3>Connections</h3>
          {status.edges.filter(edge => edge.target === selected.id || edge.kind === 'related' && edge.source === selected.id).slice(0,16).map(edge => {
            const other = status.nodes.find(node => node.id === (edge.target === selected.id ? edge.source : edge.target));
            return <div className="connection" key={edge.kind+edge.source+edge.target}><span>{other?.label}<small>{edge.kind}</small></span><button className="quiet" aria-label={'Remove connection to ' + other?.label} onClick={() => pin(edge.source,edge.target,edge.kind,true)}>×</button></div>;
          })}
          <label className="field">Connect to<select value={related} onChange={event => setRelated(event.target.value)}><option value="">Choose a concept</option>{status.nodes.filter(node => node.id !== selected.id).map(node => <option key={node.id} value={node.id}>{node.label}</option>)}</select></label>
          <div className="connection"><select aria-label="Connection type" value={kind} onChange={event => setKind(event.target.value as Edge['kind'])}><option value="prerequisite">Prerequisite</option><option value="related">Related</option></select>
            <button disabled={!related} onClick={() => pin(related,selected.id,kind,false)}>Add</button></div>
          <button className="quiet" disabled={!related} onClick={merge}>Merge into chosen concept</button>
          {issue && <p className="notice">{issue}</p>}
        </div>
      </aside>}
    </div>
  </section>;
}

