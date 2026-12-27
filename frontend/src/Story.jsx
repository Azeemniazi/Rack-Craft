import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowRightIcon, CheckIcon, ServerIcon } from './Icons';
import { CabinetFrame, StudioHardware } from './StudioArtwork';
import example from './storyExample.json';
import './story.css';

const chapters = [
  { id: 'opening', label: 'Opening' },
  { id: 'brief', label: 'The brief', length: 138 },
  { id: 'requirements', label: 'Requirements' },
  { id: 'model', label: 'Generate and validate', length: 205, beats: [.29, .50, .71, .91] },
  { id: 'compare', label: 'Compare options' },
  { id: 'assembly', label: 'Build the racks', length: 295 },
  { id: 'floor', label: 'Find a location', length: 222, beats: [.38, .72, .97] },
  { id: 'proposal', label: 'Review the proposal' },
  { id: 'benchmark', label: 'The benchmark', length: 151 },
  { id: 'finale', label: 'Live demo' },
];
const equipment = example.balanced.racks.flatMap(rack => rack.items);
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const dollar = value => currency.format(value);
const power = watts => `${(watts / 1000).toFixed(2)} kW`;
const clamp = value => Math.max(0, Math.min(1, value));
const phase = (progress, start, end) => clamp((progress - start) / (end - start));
const ease = value => 1 - (1 - value) ** 3;
const assemblyStart = .02;
const assemblyRange = .94;
chapters.find(chapter => chapter.id === 'assembly').beats = equipment.map((_, index) =>
  assemblyStart + assemblyRange * (index + 1) / equipment.length + .003);

function useChapterProgress(sections) {
  const [state, setState] = useState({ index: 0, progress: 0, reduced: false });
  useEffect(() => {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce), (max-width: 760px), (max-height: 610px)');
    let frame = 0;
    const measure = () => {
      frame = 0;
      const height = window.innerHeight;
      const bounds = sections.current.map(section => section.getBoundingClientRect());
      const index = Math.max(0, bounds.findLastIndex(box => box.top <= height * .42));
      const box = bounds[index];
      const progress = motion.matches ? 1 : clamp(-box.top / Math.max(1, box.height - height));
      const rounded = Math.round(progress * 1000) / 1000;
      setState(previous => previous.index === index && previous.progress === rounded && previous.reduced === motion.matches
        ? previous : { index, progress: rounded, reduced: motion.matches });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const linked = chapters.findIndex(chapter => `#${chapter.id}` === window.location.hash);
    if (linked > 0) sections.current[linked]?.scrollIntoView();
    schedule();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    motion.addEventListener('change', schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      motion.removeEventListener('change', schedule);
    };
  }, [sections]);
  return state;
}

function Scene({ chapter, index, sectionRef, title, description, children }) {
  return (
    <section className={`story-scene scene-${chapter.id}`} id={chapter.id} ref={sectionRef}
      style={{ '--scene-length': `${chapter.length || 100}svh` }} aria-labelledby={`title-${chapter.id}`}>
      <div className="story-panel">
        <header className="scene-title">
          <p className="scene-index"><span>{String(index + 1).padStart(2, '0')}</span>{chapter.label}</p>
          {index === 0 ? <h1 id={`title-${chapter.id}`}>{title}</h1> : <h2 id={`title-${chapter.id}`}>{title}</h2>}
          {description && <p>{description}</p>}
        </header>
        {children}
      </div>
    </section>
  );
}

function Readout({ value, label }) {
  return <div className="story-readout"><strong>{value}</strong><span>{label}</span></div>;
}

function Shot({ name, alt }) {
  return <img className="story-screenshot" src={`/story/${name}.jpg`} alt={alt} decoding="async" loading="lazy" />;
}

function Cabinet({ rack, steps, activeIndex = -1, ruler = false }) {
  const marks = [42, 35, 28, 21, 14, 7, 1];
  return (
    <div className="story-cabinet" aria-hidden="true">
      <CabinetFrame />
      <div className="story-cabinet-bay" style={{ '--units': example.rackUnits }}>
        {ruler && marks.map(unit => <span key={unit} className="story-u" style={{ gridRow: example.rackUnits - unit + 1 }}>U{unit}</span>)}
        {rack.items.map(item => {
          const spec = example.catalog[item.sku];
          const index = equipment.indexOf(item);
          const seat = steps ? clamp(steps - index) : 1;
          const row = example.rackUnits - item.start_u - spec.u + 2;
          const active = index === activeIndex;
          const travel = ease(phase(seat, .18, .97));
          return (
            <React.Fragment key={item.id}>
              {active && <div className="story-slot-target" style={{ gridRow: `${row} / span ${spec.u}` }} />}
              <div className="story-seat" style={{
                gridRow: `${row} / span ${spec.u}`,
                opacity: phase(seat, .15, .43),
                transform: `translateX(${(1 - travel) * 58}%) scale(${1 + (1 - travel) * .06})`,
              }}><StudioHardware spec={spec} /></div>
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
}

function ModelFlow({ progress }) {
  const stages = [
    ['Customer brief', 'Workload and site limits'],
    ['Model proposal', 'Hardware quantities in structured JSON'],
    ['RackCraft checks', 'Catalogue, fit, capacity, power and budget'],
    ['Design options', 'Review a draft and choose a design'],
  ];
  return <div className="story-flow">
    <ol>{stages.map(([title, body], index) => (
      <li key={title} style={{ '--light': phase(progress, .11 + index * .17, .27 + index * .17) }}>
        <span className="flow-number">{String(index + 1).padStart(2, '0')}</span>
        <h3>{title}</h3><p>{body}</p>
      </li>
    ))}</ol>
    <div className="flow-return" style={{ '--light': phase(progress, .62, .88) }}>
      <span aria-hidden="true">↶</span><p><strong>Repair feedback</strong> Failed checks go back to the model for a bounded retry.</p>
    </div>
  </div>;
}

function Assembly({ progress }) {
  const steps = phase(progress, assemblyStart, assemblyStart + assemblyRange) * equipment.length;
  const complete = Math.min(equipment.length, Math.floor(steps + .001));
  const active = complete < equipment.length ? equipment[complete] : null;
  const rackName = active?.id.split('-')[0];
  const spec = active && example.catalog[active.sku];
  const installed = equipment.slice(0, complete).reduce((sum, item) => sum + example.catalog[item.sku].watts, 0);
  return <div className="assembly-exhibit">
    <div className="assembly-stage">
      {example.balanced.racks.map(rack => <div className={`rack-display${rackName === rack.id ? ' is-active' : ''}`} key={rack.id}>
        <Cabinet rack={rack} steps={steps} activeIndex={active ? complete : -1} ruler />
        <span>{rack.id}</span>
      </div>)}
    </div>
    <aside className="assembly-summary" aria-label="Assembly status">
      <span className="story-tag"><i />{active ? rackName : 'Assembly complete'}</span>
      <h3>{active ? `Target U${active.start_u}${spec.u > 1 ? `–U${active.start_u + spec.u - 1}` : ''}` : 'Both racks built'}</h3>
      <p>{active ? spec.name : 'Seven rail-mounted devices across two racks.'}</p>
      {active && <div className="assembly-face"><StudioHardware spec={spec} thumbnail /></div>}
      <progress aria-label="Installed rack devices" max={equipment.length} value={complete} />
      <div className="assembly-counters"><span>{complete} of {equipment.length} installed</span><strong>{power(installed)}</strong></div>
      <small>Rail-mounted equipment in the recorded plan</small>
    </aside>
  </div>;
}

function FloorScene({ progress }) {
  const focus = ease(phase(progress, .12, .88));
  return <div className="floor-exhibit">
    <figure className="story-hall">
      <div className="story-hall-camera" style={{ '--zoom': 1 + .3 * focus }}>
        <div className="story-hall-photo">
          <img src="/story/floor.jpg" width="991" height="600" alt="RackCraft rendering of the surveyed Data Center Main POD Hall" loading="lazy" decoding="async" />
          {[[16, 48], [24.4, 37.4]].map(([left, top], index) => <span key={index} aria-hidden="true"
            className={`story-location-mark${progress >= .32 + index * .32 ? ' is-found' : ''}`}
            style={{ left: `${left}%`, top: `${top}%` }}>{index + 1}</span>)}
        </div>
      </div>
      <figcaption><i /> Data Center First Floor</figcaption>
    </figure>
    <div className="story-floor-locations">
      {example.placements.map((location, index) => (
        <article key={location.position} className={progress >= .32 + index * .32 ? 'is-found' : ''}>
          <span className="story-tag"><i />{location.rack}</span>
          <h3>{location.label}</h3>
          <p>{location.position}</p>
          <span>{location.action === 'use_existing_cabinet' ? 'Use installed cabinet' : 'Place new cabinet'}</span>
        </article>
      ))}
      <p className="location-note">Planning suggestions. Facilities still verifies missing site capacity data.</p>
    </div>
  </div>;
}

function Benchmark({ progress }) {
  const { benchmark } = example;
  const recovered = benchmark.methods[2].passes - benchmark.methods[1].passes;
  return <div className="story-results">
    <div className="benchmark-chart" aria-label={`Pass rates across ${benchmark.cases} scenarios`}>
      {benchmark.methods.map((method, index) => <div className="benchmark-row" key={method.name}>
        <div><span>{method.name}</span><strong>{method.percent}%</strong></div>
        <div className="benchmark-track" aria-hidden="true"><span style={{ width: `${method.percent}%`, transform: `scaleX(${ease(phase(progress, index * .12, .62 + index * .12))})` }} /></div>
        <small>{method.passes} of {benchmark.cases} passed</small>
      </div>)}
    </div>
    <div className="benchmark-callout">
      <Readout value={`+${recovered}`} label="more scenarios passed after model repair" />
      <p>Rule-based sizing passed all {benchmark.cases}. Model repair helped on this run and still left failed cases.</p>
      <small>Recorded Ollama benchmark · {benchmark.model}</small>
    </div>
  </div>;
}

function Story() {
  const sections = useRef([]);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState(false);
  const { index, progress, reduced } = useChapterProgress(sections);
  const stageProgress = target => reduced || index > target ? 1 : index === target ? progress : 0;
  function goTo(target, reveal = 0) {
    const chapter = chapters[target];
    const element = sections.current[target];
    if (!element) return;
    const top = window.scrollY + element.getBoundingClientRect().top;
    const range = Math.max(0, element.offsetHeight - window.innerHeight);
    window.scrollTo({ top: top + range * reveal, behavior: reduced || target !== index ? 'instant' : 'smooth' });
    history.replaceState(null, '', `#${chapter.id}`);
  }
  function move(direction) {
    const beats = chapters[index].beats || [];
    if (!reduced) {
      const next = direction > 0 ? beats.find(beat => beat > progress + .012)
        : [0, ...beats].findLast(beat => beat < progress - .012);
      if (next !== undefined) return goTo(index, next);
    }
    return goTo(index + direction);
  }
  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      setFullscreenError(true);
    }
  }
  useEffect(() => {
    const update = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  useEffect(() => {
    const onKey = event => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey ||
        event.target instanceof HTMLElement && event.target.matches('input, textarea, select, [contenteditable]')) return;
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      move(event.key === 'ArrowRight' ? 1 : -1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const next = chapters[index + 1];
  const canAdvance = Boolean(next);
  const scene = (at, title, description, body) => <Scene chapter={chapters[at]} index={at}
    sectionRef={element => { sections.current[at] = element; }} title={title} description={description}>{body}</Scene>;

  return (
    <>
      <a className="story-skip" href="#brief">Skip opening</a>
      <header className="story-chrome">
        <a className="story-brand" href="#opening" onClick={event => { event.preventDefault(); goTo(0); }}><ServerIcon size={19} /> RackCraft</a>
        <nav className="story-rail" aria-label="Presentation chapters">
          {chapters.map((chapter, at) => <button key={chapter.id} type="button" aria-label={`${at + 1}. ${chapter.label}`}
            aria-current={at === index ? 'step' : undefined} title={chapter.label} onClick={() => goTo(at)}>
            <span>{String(at + 1).padStart(2, '0')}</span>
          </button>)}
        </nav>
        <div className="story-header-actions">
          {document.fullscreenEnabled && <button type="button" className="story-fullscreen" onClick={toggleFullscreen}>
            {fullscreen ? 'Exit full screen' : 'Full screen'}
          </button>}
          <a className="story-exit" href="/">Open workspace <ArrowRightIcon size={14} /></a>
        </div>
      </header>
      <main className="story-main">
        {scene(0, <>From brief to<br /><em>data center</em></>, 'Follow one virtualization request as it becomes a rack plan.', <>
          <div className="opening-racks">
            {example.balanced.racks.map(rack => <Cabinet key={rack.id} rack={rack} />)}
          </div>
          <button type="button" className="story-primary opening-action" onClick={() => goTo(1)}>Start the story <ArrowRightIcon size={17} /></button>
        </>)}
        {scene(1, 'A request in plain English', null, <div className="brief-exhibit">
          <blockquote>“Size a branch virtualization setup for two racks in our data center. Keep it within budget.”</blockquote>
          <div className="story-readouts" style={{ '--emphasis': phase(stageProgress(1), .12, .72) }}>
            <Readout value={`${example.demand.cpu} vCPU`} label="Compute" />
            <Readout value={`${example.demand.ram_gb} GB`} label="Memory" />
            <Readout value={`${example.demand.storage_tb} TB`} label="Raw storage" />
          </div>
        </div>)}
        {scene(2, 'From words to requirements', 'The engineer checks the brief and edits the limits before sizing.', <div className="story-media-split">
          <Shot name="intake" alt="RackCraft intake showing the branch virtualization request and workload summary" />
          <div className="story-stack"><Readout value={`${example.balanced.racks.length} racks`} label="Cabinet count" />
            <Readout value={`${example.rackPowerKw} kW`} label="Power cap per rack" />
            <Readout value={dollar(example.budgetUsd)} label="Equipment budget" /></div>
        </div>)}
        {scene(3, 'What the model does', 'The model proposes hardware. RackCraft checks the draft against project constraints.',
          <ModelFlow progress={stageProgress(3)} />)}
        {scene(4, 'Same request, three designs', 'The recorded workspace run uses rule-based sizing for this comparison.', <div className="story-media-split">
          <Shot name="compare" alt="Actual comparison screen showing Lowest cost, Balanced, and Most headroom" />
          <div className="story-options">{example.options.map(option => <div key={option.name} className={option.name === 'Balanced' ? 'chosen' : ''}>
            <strong>{option.name}</strong><span>{dollar(option.cost)}</span><small>{option.cpu} vCPU · {power(option.watts)}</small>
          </div>)}</div>
        </div>)}
        {scene(5, 'Build the racks', 'Scroll to seat each chassis in its actual rack-unit position.',
          <Assembly progress={stageProgress(5)} />)}
        {scene(6, 'Find a place in the data center', 'RackCraft ranks positions that can host the two cabinets.',
          <FloorScene progress={stageProgress(6)} />)}
        {scene(7, 'Leave with a proposal', 'The draft records the selected equipment, estimates, and confirmed locations.', <div className="story-media-split">
          <Shot name="proposal" alt="RackCraft planning proposal with the actual bill of materials and rack elevation" />
          <div className="story-stack"><Readout value={dollar(example.balanced.cost)} label="Estimated equipment cost" />
            <Readout value={power(example.balanced.watts)} label="Equipment load" />
            <div className="story-tag"><CheckIcon size={15} /> PDF, CSV and JSON</div></div>
        </div>)}
        {scene(8, 'Did repair improve the result?', 'A recorded local-model benchmark compared all three methods on the same scenarios.',
          <Benchmark progress={stageProgress(8)} />)}
        {scene(9, 'See it in the workspace', 'Generate a design, assemble the racks, and review where they could go.', <div className="story-finale">
          <a className="story-primary" href="/">Open live RackCraft <ArrowRightIcon size={18} /></a>
          <button className="story-quiet" type="button" onClick={() => goTo(0)}>Replay from the start</button>
          <p>Presentation uses a recorded design and benchmark from the project.</p>
        </div>)}
      </main>
      <footer className="story-controls">
        <span className="current-chapter"><b>{String(index + 1).padStart(2, '0')}</b> {chapters[index].label}</span>
        <span className="story-hint" role={fullscreenError ? 'status' : undefined}>
          {fullscreenError ? 'Use your browser’s full-screen command' : reduced ? 'Choose a chapter to jump' : 'Scroll to reveal · ← → to navigate'}
        </span>
        <div className="story-arrows">
          <button type="button" aria-label="Previous step" disabled={index === 0} onClick={() => move(-1)}>←</button>
          <button type="button" aria-label="Next step" disabled={!canAdvance} onClick={() => move(1)}>→</button>
        </div>
        <div className="whole-progress" aria-hidden="true" style={{ transform: `scaleX(${(index + (canAdvance ? progress : 1)) / chapters.length})` }} />
      </footer>
    </>
  );
}

createRoot(document.getElementById('root')).render(<Story />);
