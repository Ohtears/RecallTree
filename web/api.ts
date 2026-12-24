export type Node = { id:string; label:string; path:string; noteId:string; due:number|null; status:string; selected:boolean; locked:boolean; passed:boolean; reviewed:boolean };
export type Edge = {source:string;target:string;kind:'prerequisite'|'related';manual:number};
export type Settings = {time:string;limit:number;reminders:boolean;model:{provider:string;id:string}|null;bonus:string[]};
export type Selection = {include:string[];exclude:string[]};
export type Status = {
  nodes:Node[]; edges:Edge[]; folders:string[]; noteCount:number; analyzed:number; due:number; vault:string; timeZone:string; preferredSubject:string;
  settings:Settings; roots:Selection; pending:{from:string;value:Selection}|null; nextMonday:string;
  analysis:{working:boolean;message:string}; indexStatus:string;
};
export type Reference = {noteId:string;path:string;evidence:string;digest:string};
export type ReviewState = {
  id:string;position:number;size:number;message?:string;canBonus:boolean;
  question?:{id:string;title:string;kind:string;prompt:string;answer?:string;sources?:Reference[]};
  reviews:{question:string;rating:number;next_due:number|null;kind:string}[];
};
export type Detail = {label:string;path:string;evidence:string;note_id:string;history:{rating:number;created:number;next_due:number|null;kind:string}[]};

export async function api<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch('/api/' + url, {
    method,
    ...(body === undefined ? {} : {headers: {'Content-Type':'application/json'}, body:JSON.stringify(body)}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || 'This request could not be completed.');
  return result as T;
}

export const basename = (path: string) => path.split('/').at(-1)?.replace(/\.md$/,'') || '';
export const shortDate = (time: number, timeZone: string) => new Intl.DateTimeFormat('en', { month:'short', day:'numeric', timeZone }).format(time);
export const obsidian = (path: string, vault: string) => 'obsidian://open?path=' + encodeURIComponent(vault + '/' + path);
export const grades = ['Again','Hard','Good','Easy'];
export const kinds: Record<string,string> = {
  recall:'From your notes', connections:'Connect notes', general:'General knowledge', reasoning:'Advanced reasoning', challenge:'Challenge problem',
};
