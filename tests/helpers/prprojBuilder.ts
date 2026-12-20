/**
 * Genera progetti .prproj sintetici con la stessa struttura a oggetti dei
 * file reali di Premiere Pro (verificata sui progetti modello 2026/2027).
 * Serve a provare casi assenti nei modelli Adobe: file su disco, audio
 * collegato, transizioni, velocità, fermo immagine, sequenze annidate.
 */
const TPS = 254016000000n;

export interface Fps {
  num: number;
  den: number;
}

export interface MediaSpec {
  key: string;
  /** Percorso del file; assente = media generato (grafica). */
  path?: string;
  title?: string;
  video?: { rate: Fps; width: number; height: number; durationFrames?: number; still?: boolean };
  audio?: { sampleRate: number; channels: number; durationSeconds: number };
}

export interface ClipSpec {
  media?: string;
  nested?: string;
  /** Fotogrammi della sequenza. */
  start: number;
  end: number;
  /** Fotogrammi della sequenza nel tempo sorgente. */
  in?: number;
  out?: number;
  speed?: number;
  disabled?: boolean;
  name?: string;
  channelGroup?: number;
  omitStart?: boolean;
}

export interface TransitionSpec {
  start: number;
  end: number;
  matchName?: string;
}

export interface TrackSpec {
  clips: ClipSpec[];
  transitions?: TransitionSpec[];
  locked?: boolean;
  muted?: boolean;
  channelType?: number;
}

export interface MarkerSpec {
  name: string;
  start: number;
  duration?: number;
  comment?: string;
  type?: string;
}

export interface SequenceSpec {
  key: string;
  name: string;
  rate: Fps;
  width: number;
  height: number;
  displayFormat?: number;
  zeroPointFrames?: number;
  fieldType?: number;
  bin?: string;
  video: TrackSpec[];
  audio: TrackSpec[];
  markers?: MarkerSpec[];
}

export interface ProjectSpec {
  media: MediaSpec[];
  sequences: SequenceSpec[];
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const tpf = (r: Fps) => (TPS * BigInt(r.den)) / BigInt(r.num);

export function buildPrproj(spec: ProjectSpec): string {
  let nextId = 2;
  let uidCounter = 0;
  const uid = () => `00000000-0000-4000-8000-${(++uidCounter).toString(16).padStart(12, '0')}`;
  const objects: string[] = [];
  const add = (xml: string) => objects.push(xml);
  const newId = () => String(nextId++);

  const mediaObj = new Map<string, { mediaUid: string; masterUid: string; spec: MediaSpec; projectItemUid: string }>();
  const seqObj = new Map<string, { seqUid: string; projectItemUid: string; masterUid: string }>();
  const rootItems: { uid: string; bin?: string }[] = [];

  // ── Media e master clip ──
  for (const m of spec.media) {
    const mediaUid = uid();
    const masterUid = uid();
    const projectItemUid = uid();
    let vsRef = '';
    let asRef = '';
    if (m.video) {
      const vs = newId();
      vsRef = `<VideoStream ObjectRef="${vs}"/>`;
      const dur = m.video.still ? 'Infinite' : String(tpf(m.video.rate) * BigInt(m.video.durationFrames ?? 0));
      add(`<VideoStream ObjectID="${vs}" ClassID="vs" Version="1"><FrameRate>${tpf(m.video.rate)}</FrameRate><FrameRect>0,0,${m.video.width},${m.video.height}</FrameRect>${
        m.video.still ? '<IsStill>true</IsStill>' : `<Duration>${dur}</Duration>`
      }<PixelAspectRatio>1,1</PixelAspectRatio><FieldType>0</FieldType></VideoStream>`);
    }
    if (m.audio) {
      const as = newId();
      asRef = `<AudioStream ObjectRef="${as}"/>`;
      add(`<AudioStream ObjectID="${as}" ClassID="as" Version="1"><FrameRate>${TPS / BigInt(m.audio.sampleRate)}</FrameRate><Duration>${
        TPS * BigInt(m.audio.durationSeconds)
      }</Duration></AudioStream>`);
    }
    const synthetic = !m.path;
    add(
      `<Media ObjectUID="${mediaUid}" ClassID="media" Version="30">${vsRef}${asRef}<FilePath>${esc(m.path ?? '1196574294')}</FilePath><ImplementationID>${
        synthetic ? '42008e7a-de6f-4270-96de-7e287abb9b4b' : '1fa18bfa-255c-44b1-ad73-56bcd99fceaf'
      }</ImplementationID><Title>${esc(m.title ?? (m.path ? m.path.split('/').pop()! : 'Graphic'))}</Title>${
        synthetic ? '<Infinite>true</Infinite>' : ''
      }<ActualMediaFilePath>${esc(m.path ?? '1196574294')}</ActualMediaFilePath></Media>`,
    );
    const clips: string[] = [];
    for (const kind of ['Video', 'Audio'] as const) {
      if ((kind === 'Video' && !m.video) || (kind === 'Audio' && !m.audio)) continue;
      const src = newId();
      add(`<${kind}MediaSource ObjectID="${src}" ClassID="src" Version="2"><MediaSource Version="4"><Content Version="10"/><Media ObjectURef="${mediaUid}"/></MediaSource><OriginalDuration>0</OriginalDuration></${kind}MediaSource>`);
      const clip = newId();
      add(`<${kind}Clip ObjectID="${clip}" ClassID="clip" Version="11"><Clip Version="18"><Source ObjectRef="${src}"/><ClipID>${uid()}</ClipID></Clip></${kind}Clip>`);
      clips.push(`<Clip Index="${clips.length}" ObjectRef="${clip}"/>`);
    }
    add(`<MasterClip ObjectUID="${masterUid}" ClassID="mc" Version="11"><Clips Version="1">${clips.join('')}</Clips><Name>${esc(m.title ?? m.path?.split('/').pop() ?? 'Graphic')}</Name></MasterClip>`);
    add(`<ClipProjectItem ObjectUID="${projectItemUid}" ClassID="cpi" Version="1"><ProjectItem Version="1"><Name>${esc(m.title ?? m.path?.split('/').pop() ?? 'Graphic')}</Name></ProjectItem><MasterClip ObjectURef="${masterUid}"/></ClipProjectItem>`);
    mediaObj.set(m.key, { mediaUid, masterUid, spec: m, projectItemUid });
    rootItems.push({ uid: projectItemUid, bin: 'Media' });
  }

  for (const s of spec.sequences) seqObj.set(s.key, { seqUid: uid(), projectItemUid: uid(), masterUid: uid() });

  // ── Sequenze ──
  for (const s of spec.sequences) {
    const { seqUid, projectItemUid, masterUid } = seqObj.get(s.key)!;
    const seqTpf = tpf(s.rate);
    const ticks = (frames: number) => BigInt(frames) * seqTpf;

    // Master clip della sequenza (come nel pannello Progetto).
    const seqClips: string[] = [];
    for (const kind of ['Video', 'Audio'] as const) {
      const src = newId();
      add(`<${kind}SequenceSource ObjectID="${src}" ClassID="ss" Version="7"><SequenceSource Version="4"><Content Version="10"/><Sequence ObjectURef="${seqUid}"/></SequenceSource><OriginalDuration>0</OriginalDuration></${kind}SequenceSource>`);
      const clip = newId();
      add(`<${kind}Clip ObjectID="${clip}" ClassID="clip" Version="8"><Clip Version="18"><Source ObjectRef="${src}"/><ClipID>${uid()}</ClipID></Clip></${kind}Clip>`);
      seqClips.push(`<Clip Index="${seqClips.length}" ObjectRef="${clip}"/>`);
    }
    add(`<MasterClip ObjectUID="${masterUid}" ClassID="mc" Version="11"><Clips Version="1">${seqClips.join('')}</Clips><Name>${esc(s.name)}</Name></MasterClip>`);
    add(`<ClipProjectItem ObjectUID="${projectItemUid}" ClassID="cpi" Version="1"><ProjectItem Version="1"><Name>${esc(s.name)}</Name></ProjectItem><MasterClip ObjectURef="${masterUid}"/></ClipProjectItem>`);
    rootItems.push({ uid: projectItemUid, bin: s.bin });

    const trackXml = (kind: 'Video' | 'Audio', t: TrackSpec, index: number): string => {
      const trackUid = uid();
      const items: string[] = [];
      t.clips.forEach((c, ci) => {
        let sourceRef: string;
        let masterRef: string;
        if (c.nested) {
          const n = seqObj.get(c.nested)!;
          const src = newId();
          add(`<${kind}SequenceSource ObjectID="${src}" ClassID="ss" Version="7"><SequenceSource Version="4"><Content Version="10"/><Sequence ObjectURef="${n.seqUid}"/></SequenceSource></${kind}SequenceSource>`);
          sourceRef = src;
          masterRef = n.masterUid;
        } else {
          const m = mediaObj.get(c.media!)!;
          const src = newId();
          add(`<${kind}MediaSource ObjectID="${src}" ClassID="src" Version="2"><MediaSource Version="4"><Content Version="10"/><Media ObjectURef="${m.mediaUid}"/></MediaSource></${kind}MediaSource>`);
          sourceRef = src;
          masterRef = m.masterUid;
        }
        const speed = c.speed ?? 1;
        const synthetic = c.media ? !mediaObj.get(c.media)!.spec.path : false;
        const inF = c.in ?? 0;
        const inTicks = synthetic ? TPS * 3600n : ticks(inF);
        const outTicks = c.out !== undefined ? ticks(c.out) : inTicks + BigInt(Math.round(Number(ticks(c.end - c.start)) * Math.abs(speed)));
        const clipId = newId();
        add(
          `<${kind}Clip ObjectID="${clipId}" ClassID="clip" Version="11"><Clip Version="18"><Source ObjectRef="${sourceRef}"/><ClipID>${uid()}</ClipID><InPoint>${inTicks}</InPoint><OutPoint>${outTicks}</OutPoint>${
            speed !== 1 ? `<PlaybackSpeed>${speed}.</PlaybackSpeed>` : ''
          }</Clip>${kind === 'Audio' ? '<AudioChannelLayout>[{"channellabel":100},{"channellabel":101}]</AudioChannelLayout>' : ''}</${kind}Clip>`,
        );
        const sub = newId();
        add(`<SubClip ObjectID="${sub}" ClassID="sub" Version="5"><Clip ObjectRef="${clipId}"/><MasterClip ObjectURef="${masterRef}"/><Name>${esc(c.name ?? (c.media ? mediaObj.get(c.media)!.spec.title ?? mediaObj.get(c.media)!.spec.path!.split('/').pop()! : 'Nested'))}</Name><OrigChGrp>${c.channelGroup ?? 0}</OrigChGrp></SubClip>`);
        const item = newId();
        add(
          `<${kind}ClipTrackItem ObjectID="${item}" ClassID="cti" Version="6"><ClipTrackItem Version="8"><ComponentOwner Version="1"/><TrackItem Version="3">${
            c.omitStart ? '' : `<Start>${ticks(c.start)}</Start>`
          }<End>${ticks(c.end)}</End></TrackItem><SubClip ObjectRef="${sub}"/></ClipTrackItem>${c.disabled ? '<Disabled>true</Disabled>' : ''}</${kind}ClipTrackItem>`,
        );
        items.push(`<TrackItem Index="${ci}" ObjectRef="${item}"/>`);
      });
      const transitions: string[] = [];
      (t.transitions ?? []).forEach((tr, ti) => {
        const comp = newId();
        add(`<VideoTransitionComponent ObjectID="${comp}" ClassID="vtc" Version="1"><Component Version="7"><MatchName>${esc(tr.matchName ?? 'AE.ADBE Cross Dissolve New')}</MatchName></Component></VideoTransitionComponent>`);
        const item = newId();
        add(`<${kind}TransitionTrackItem ObjectID="${item}" ClassID="tti" Version="5"><TransitionTrackItem Version="6"><TrackItem Version="3"><Start>${ticks(tr.start)}</Start><End>${ticks(tr.end)}</End></TrackItem><Transition ObjectRef="${comp}"/></TransitionTrackItem></${kind}TransitionTrackItem>`);
        transitions.push(`<TrackItem Index="${ti}" ObjectRef="${item}"/>`);
      });
      add(
        `<${kind}ClipTrack ObjectUID="${trackUid}" ClassID="ct" Version="1"><ClipTrack Version="2"><Track Version="3"><ID>${index + 1}</ID><IsLocked>${!!t.locked}</IsLocked><IsMuted>${!!t.muted}</IsMuted><Index>${index}</Index></Track><ClipItems Version="3"><TrackItems Version="1">${items.join(
          '',
        )}</TrackItems><Index>${index}</Index></ClipItems><TransitionItems Version="3"><TrackItems Version="1">${transitions.join('')}</TrackItems></TransitionItems></ClipTrack>${
          kind === 'Audio' ? `<AudioTrack Version="11"><ChannelType>${t.channelType ?? 1}</ChannelType><FrameRate>5292000</FrameRate></AudioTrack>` : ''
        }</${kind}ClipTrack>`,
      );
      return `<Track Index="${index}" ObjectURef="${trackUid}"/>`;
    };

    const vTracks = s.video.map((t, i) => trackXml('Video', t, i)).join('');
    const aTracks = s.audio.map((t, i) => trackXml('Audio', t, i)).join('');
    const vg = newId();
    add(`<VideoTrackGroup ObjectID="${vg}" ClassID="vtg" Version="13"><TrackGroup Version="1"><Tracks Version="1">${vTracks}</Tracks><FrameRate>${seqTpf}</FrameRate></TrackGroup><PixelAspectRatio>1,1</PixelAspectRatio><FrameRect>0,0,${s.width},${s.height}</FrameRect><FieldType>${s.fieldType ?? 0}</FieldType></VideoTrackGroup>`);
    const ag = newId();
    add(`<AudioTrackGroup ObjectID="${ag}" ClassID="atg" Version="6"><TrackGroup Version="1"><Tracks Version="1">${aTracks}</Tracks><FrameRate>5292000</FrameRate></TrackGroup></AudioTrackGroup>`);
    const dg = newId();
    add(`<DataTrackGroup ObjectID="${dg}" ClassID="dtg" Version="1"><TrackGroup Version="1"><Tracks Version="1"/><FrameRate>${seqTpf}</FrameRate></TrackGroup></DataTrackGroup>`);

    const markerEntries: string[] = [];
    (s.markers ?? []).forEach((m, i) => {
      const id = newId();
      const dva: Record<string, unknown> = { mMarkerID: uid(), mName: m.name, mStartTime: { ticks: 0 }, mType: m.type ?? 'Comment' };
      if (m.comment) dva.mComment = m.comment;
      let json = JSON.stringify({ DVAMarker: dva }).replace('"ticks":0', `"ticks":${ticks(m.start)}`);
      if (m.duration) json = json.replace('}}', `,"mDuration":{"ticks":${ticks(m.duration)}}}}`);
      add(`<Marker ObjectID="${id}" ClassID="mk" Version="3"><DVAMarker>${esc(json)}</DVAMarker></Marker>`);
      markerEntries.push(`<Marker Version="1" Index="${i}"><First>${uid()}</First><Second ObjectRef="${id}"/></Marker>`);
    });
    const markersId = newId();
    add(`<Markers ObjectID="${markersId}" ClassID="mks" Version="4"><Markers Version="1">${markerEntries.join('')}</Markers></Markers>`);

    add(
      `<Sequence ObjectUID="${seqUid}" ClassID="6a15d903-8739-11d5-af2d-9b7855ad8974" Version="11"><Node Version="1"><Properties Version="1"><MZ.Sequence.VideoTimeDisplayFormat>${
        s.displayFormat ?? 101
      }</MZ.Sequence.VideoTimeDisplayFormat><MZ.ZeroPoint>${ticks(s.zeroPointFrames ?? 0)}</MZ.ZeroPoint></Properties></Node><MarkerOwner Version="1"><Markers ObjectRef="${markersId}"/></MarkerOwner><PersistentGroupContainer Version="1"><LinkContainer Version="1"/></PersistentGroupContainer><TrackGroups Version="1"><TrackGroup Version="1" Index="0"><First>228cda18-3625-4d2d-951e-348879e4ed93</First><Second ObjectRef="${vg}"/></TrackGroup><TrackGroup Version="1" Index="1"><First>80b8e3d5-6dca-4195-aefb-cb5f407ab009</First><Second ObjectRef="${ag}"/></TrackGroup><TrackGroup Version="1" Index="2"><First>d8143ffe-eec4-4d2a-a909-d5f7bf094dc5</First><Second ObjectRef="${dg}"/></TrackGroup></TrackGroups><Name>${esc(
        s.name,
      )}</Name></Sequence>`,
    );
  }

  // ── Contenitori del pannello Progetto ──
  const rootUid = uid();
  const bins = new Map<string, string[]>();
  const rootList: string[] = [];
  for (const item of rootItems) {
    if (item.bin) {
      const list = bins.get(item.bin) ?? [];
      list.push(item.uid);
      bins.set(item.bin, list);
    } else rootList.push(item.uid);
  }
  for (const [name, uids] of bins) {
    const binUid = uid();
    add(`<BinProjectItem ObjectUID="${binUid}" ClassID="bin" Version="1"><ProjectItem Version="1"><Name>${esc(name)}</Name></ProjectItem><ProjectItemContainer Version="1"><Items Version="1">${uids
      .map((u, i) => `<Item Index="${i}" ObjectURef="${u}"/>`)
      .join('')}</Items></ProjectItemContainer></BinProjectItem>`);
    rootList.push(binUid);
  }
  add(`<RootProjectItem ObjectUID="${rootUid}" ClassID="root" Version="1"><ProjectItem Version="1"><Name>Root Bin</Name></ProjectItem><ProjectItemContainer Version="1"><Items Version="1">${rootList
    .map((u, i) => `<Item Index="${i}" ObjectURef="${u}"/>`)
    .join('')}</Items></ProjectItemContainer></RootProjectItem>`);

  const project = `<Project ObjectID="1" ClassID="62ad66dd-0dcd-42da-a660-6d8fbde94876" Version="42"><Node Version="1"><Properties Version="1"><MZ.BuildVersion.Created>25.0.0x61 - Mon Jan 13 10:00:00 2025</MZ.BuildVersion.Created><MZ.BuildVersion.Modified>26.1.0x12 - Mon Dec 01 10:00:00 2026</MZ.BuildVersion.Modified></Properties></Node><RootProjectItem ObjectURef="${rootUid}"/></Project>`;
  return `<?xml version="1.0" encoding="UTF-8" ?>\n<PremiereData Version="3">\n<Project ObjectRef="1"/>\n${project}\n${objects.join('\n')}\n</PremiereData>\n`;
}

// ───────────────────────── Progetto di riferimento ─────────────────────────

const R25: Fps = { num: 25, den: 1 };

/**
 * "Montaggio di prova": 25 fps, 1920×1080, timecode di partenza 01:00:00:00.
 *  V1  A001 [0–100) · dissolvenza 94–106 · A002 [100–200) · A001 al 200% [200–250) · vuoto · grafica [260–300)
 *  V2  logo.png [50–150) · A002 disattivata [175–225)
 *  V3  sequenza annidata "Inserto" [120–170)
 *  A1  audio A001 [0–100) · audio A002 [100–200)          (collegati al video)
 *  A2  musica [0–250)
 */
export function referenceProjectSpec(mediaRoot = '/Volumes/Media/Progetto Demo'): ProjectSpec {
  return {
    media: [
      { key: 'a001', path: `${mediaRoot}/A001_C001.mov`, video: { rate: R25, width: 1920, height: 1080, durationFrames: 300 }, audio: { sampleRate: 48000, channels: 2, durationSeconds: 12 } },
      { key: 'a002', path: `${mediaRoot}/A002_C002.mov`, video: { rate: R25, width: 1920, height: 1080, durationFrames: 250 }, audio: { sampleRate: 48000, channels: 2, durationSeconds: 10 } },
      { key: 'music', path: `${mediaRoot}/Musica di sottofondo.wav`, audio: { sampleRate: 48000, channels: 2, durationSeconds: 20 } },
      { key: 'logo', path: `${mediaRoot}/logo.png`, video: { rate: R25, width: 1920, height: 1080, still: true } },
      { key: 'gfx', title: 'Graphic', video: { rate: R25, width: 1920, height: 1080 } },
    ],
    sequences: [
      {
        key: 'insert',
        name: 'Inserto',
        bin: 'Sequenze',
        rate: R25,
        width: 1920,
        height: 1080,
        video: [{ clips: [{ media: 'a002', start: 0, end: 50, in: 0 }] }],
        audio: [{ clips: [{ media: 'a002', start: 0, end: 50, in: 0 }] }],
      },
      {
        key: 'main',
        name: 'Montaggio di prova',
        bin: 'Sequenze',
        rate: R25,
        width: 1920,
        height: 1080,
        displayFormat: 101,
        zeroPointFrames: 90000,
        video: [
          {
            clips: [
              { media: 'a001', start: 0, end: 100, in: 25, omitStart: true },
              { media: 'a002', start: 100, end: 200, in: 50 },
              { media: 'a001', start: 200, end: 250, in: 125, speed: 2 },
              { media: 'gfx', start: 260, end: 300, name: 'Titolo di coda' },
            ],
            transitions: [{ start: 94, end: 106 }],
          },
          {
            clips: [
              { media: 'logo', start: 50, end: 150, in: 0 },
              { media: 'a002', start: 175, end: 225, in: 0, disabled: true },
            ],
          },
          { clips: [{ nested: 'insert', start: 120, end: 170, in: 0, name: 'Inserto' }] },
        ],
        audio: [
          {
            clips: [
              { media: 'a001', start: 0, end: 100, in: 25 },
              { media: 'a002', start: 100, end: 200, in: 50 },
            ],
          },
          { clips: [{ media: 'music', start: 0, end: 250, in: 0, name: 'Musica di sottofondo.wav' }] },
        ],
        markers: [
          { name: 'Inizio', start: 25, comment: 'Primo marker' },
          { name: 'Fine', start: 150, duration: 25, comment: 'Marker con durata' },
          { name: 'Capitolo 1', start: 200, type: 'Chapter' },
        ],
      },
    ],
  };
}
