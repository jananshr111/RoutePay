import React, {useState} from 'react';
import {Building2, CalendarRange, Layers, SlidersHorizontal, ChevronDown, RotateCcw} from 'lucide-react';
import {date} from './format.js';
import {PERIODS, UNASSIGNED, stationOptions, cycleOptions, selectedStations, selectedCycles, setStations, toggle, validateScope, periodRange, sameScope, allScope, stationOf, cairoDate} from './scope.js';

const stationName = code => code === UNASSIGNED ? 'Unassigned station' : code;
const day = text => date(`${text}T12:00:00Z`);

export function rangeText(period) {
  const range = periodRange(period);
  if (!range) return 'Choose a date';
  if (!range.from) return 'All dates';
  return range.from === range.to ? day(range.from) : `${day(range.from)} – ${day(range.to)}`;
}

function Dropdown({icon: Icon, legend, summary, children}) {
  return <details className="scope-dropdown">
    <summary><Icon size={17}/><span><small>{legend}</small><strong>{summary}</strong></span><ChevronDown size={15} className="scope-chevron"/></summary>
    <fieldset className="scope-options"><legend className="sr-only">{legend}</legend>{children}</fieldset>
  </details>;
}

function Check({label, detail, checked, onChange}) {
  return <label className="scope-check"><input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)}/><span>{label}</span>{detail && <small>{detail}</small>}</label>;
}

export default function ScopeFilters({cycles, applied, onApply, busy}) {
  const [draft, setDraft] = useState(applied);
  const stations = stationOptions(cycles), options = cycleOptions(draft, cycles);
  const chosenStations = selectedStations(draft, cycles), chosenCycles = selectedCycles(draft, cycles);
  const problem = validateScope(draft, cycles), changed = !sameScope(draft, applied);
  const period = draft.period;
  const setPeriod = next => setDraft(d => ({...d, period: {...d.period, ...next}}));
  const changeType = type => {
    const today = cairoDate(new Date());
    const current = period.date || today;
    setPeriod({type, date: type === 'all' ? period.date : type === 'monthly' ? current.slice(0, 7) : current.length === 7 ? `${current}-01` : current});
  };
  const stationSummary = draft.stations.all ? `All stations · ${stations.length}` : chosenStations.length === 1 ? stationName(chosenStations[0]) : chosenStations.length ? `${chosenStations.length} stations` : 'None selected';
  const cycleSummary = draft.cycles.all ? `All cycles · ${options.length}` : chosenCycles.length === 1 ? chosenCycles[0].name : chosenCycles.length ? `${chosenCycles.length} cycles` : 'None selected';
  const submit = e => { e.preventDefault(); if (!problem) onApply(draft); };

  return <form className="panel scope-filters" aria-label="Overview filters" onSubmit={submit}>
    <div className="scope-filter-head"><SlidersHorizontal size={17}/><div><p className="eyebrow">REPORT SCOPE · READ ONLY</p><p className="muted small-text">Choose stations, then cycles, then a period. Results update when you apply.</p></div></div>
    <div className="scope-filter-row">
      <Dropdown icon={Building2} legend="Stations" summary={stationSummary}>
        <Check label="All stations" checked={draft.stations.all} onChange={on => setDraft(d => setStations(d, {all: on, codes: on ? [] : selectedStations(d, cycles)}, cycles))}/>
        <div className="scope-option-list">{stations.map(s => <Check key={s.code} label={stationName(s.code)} detail={`${s.count} ${s.count === 1 ? 'cycle' : 'cycles'}`} checked={draft.stations.all || draft.stations.codes.includes(s.code)}
          onChange={on => setDraft(d => setStations(d, {all: false, codes: toggle(selectedStations(d, cycles), s.code, on)}, cycles))}/>)}</div>
      </Dropdown>
      <Dropdown icon={Layers} legend="Cycles" summary={cycleSummary}>
        <Check label="All cycles in selected stations" checked={draft.cycles.all} onChange={on => setDraft(d => ({...d, cycles: {all: on, ids: on ? [] : selectedCycles(d, cycles).map(c => c.id)}}))}/>
        <div className="scope-option-list">{options.length ? options.map(c => <Check key={c.id} label={c.name} detail={`${stationName(stationOf(c))} · ${date(c.date)}`} checked={draft.cycles.all || draft.cycles.ids.includes(c.id)}
          onChange={on => setDraft(d => ({...d, cycles: {all: false, ids: toggle(selectedCycles(d, cycles).map(x => x.id), c.id, on)}}))}/>) : <p className="muted small-text">Select a station to see its cycles.</p>}</div>
      </Dropdown>
      <div className="scope-period"><CalendarRange size={17}/>
        <label className="field compact"><span>Period</span><select aria-label="Period" value={period.type} onChange={e => changeType(e.target.value)}>{PERIODS.map(([id, text]) => <option key={id} value={id}>{text}</option>)}</select></label>
        {period.type === 'monthly' ? <label className="field compact"><span>Month</span><input aria-label="Month" type="month" value={period.date.slice(0, 7)} onChange={e => setPeriod({date: e.target.value})}/></label>
          : period.type !== 'all' && <label className="field compact"><span>{period.type === 'weekly' ? 'Week starts' : 'Day'}</span><input aria-label={period.type === 'weekly' ? 'Week starts' : 'Day'} type="date" value={period.date} onChange={e => setPeriod({date: e.target.value})}/></label>}
      </div>
      <div className="scope-actions">
        <button type="button" className="button small" onClick={() => setDraft(allScope(draft.period))} disabled={draft.stations.all && draft.cycles.all}><RotateCcw size={14}/> Select all</button>
        <button type="submit" className="button primary" disabled={!!problem || busy || !changed}>Apply filters</button>
      </div>
    </div>
    <p className={`scope-status ${problem ? 'invalid' : ''}`} role={problem ? 'alert' : 'status'}>{problem || `${chosenStations.length} ${chosenStations.length === 1 ? 'station' : 'stations'} · ${chosenCycles.length} ${chosenCycles.length === 1 ? 'cycle' : 'cycles'} · ${rangeText(period)} · Africa/Cairo${changed ? ' · Not applied yet' : ''}`}</p>
  </form>;
}
