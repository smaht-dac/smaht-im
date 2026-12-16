/**
 * Modals.jsx — all dialog/overlay components
 */

import React, { useState, useEffect } from 'react';
import { Box, Text, useInput, useStdout } from 'ink';
import TextInput from 'ink-text-input';
import { folderLabel, LOG_FILE, findItemsByUuidAcrossFolders, QUERY_LIMIT_PRESETS, formatQueryLimit } from './core.js';
import { trunc, Spinner, ItemDetailPanel, visibleWindow } from './Panels.jsx';
import {
  DEFAULT_BINDINGS,
  bindingLabel,
  findCollision,
  captureKey,
} from './keybindings.js';

// ── Shared layout ─────────────────────────────────────────────────────────────

function Dialog({ title, titleColor = 'cyan', width = 64, children }) {
  return (
    <Box
      flexDirection="column"
      borderStyle="double"
      borderColor={titleColor}
      width={width}
      paddingX={2}
      paddingY={1}
    >
      <Text bold color={titleColor}>
        {title}
      </Text>
      <Box height={1} />
      {children}
    </Box>
  );
}

function Row({ label, value, labelColor = 'gray' }) {
  return (
    <Box>
      <Text color={labelColor}>{label.padEnd(20)}</Text>
      <Text>{value}</Text>
    </Box>
  );
}

function ButtonBar({ buttons }) {
  // buttons: [{ label, color, key }]
  return (
    <Box marginTop={1} gap={2}>
      {buttons.map(b => (
        <Text key={b.key} color={b.color ?? 'white'}>
          [{b.key}] {b.label}
        </Text>
      ))}
    </Box>
  );
}

// ── SnapshotModal ─────────────────────────────────────────────────────────────

export function SnapshotModal({ activeFolder, onConfirm, onCancel }) {
  const [name, setName] = useState('');

  useInput((input, key) => {
    if (key.escape) onCancel();
  });

  return (
    <Dialog title="📸 New Snapshot" titleColor="cyan" width={60}>
      <Text color="gray">
        Creates a named copy of the working copy as a new branch.
      </Text>
      <Text color="gray">The active folder is NOT changed.</Text>
      <Box height={1} />
      <Text color="yellow">Snapshot name (Enter to create):</Text>
      <Box marginTop={1}>
        <Text color="gray">Name: </Text>
        <TextInput
          value={name}
          onChange={setName}
          placeholder="e.g. staging  or  donor-test"
          onSubmit={v => { if (v.trim()) onConfirm(v.trim()); }}
        />
      </Box>
      <ButtonBar
        buttons={[
          { key: 'Enter', label: 'Create', color: 'green' },
          { key: 'Esc', label: 'Cancel', color: 'red' },
        ]}
      />
    </Dialog>
  );
}

// ── RenameModal ───────────────────────────────────────────────────────────────

export function RenameModal({ folder, onConfirm, onCancel }) {
  const current = folderLabel(folder.name);
  const [name, setName] = useState(current);

  useInput((input, key) => {
    if (key.escape) { onCancel(); return; }
  });

  return (
    <Dialog title={`✎  Rename '${current}'`} titleColor="yellow" width={62}>
      <Box>
        <Text color="gray">New name  </Text>
        <TextInput
          value={name}
          onChange={setName}
          placeholder={current}
          onSubmit={v => { if (v.trim()) onConfirm(v.trim()); }}
        />
      </Box>
      <ButtonBar buttons={[
        { key: 'Enter', label: 'Rename', color: 'yellow' },
        { key: 'Esc',   label: 'Cancel', color: 'red' },
      ]} />
    </Dialog>
  );
}

// ── DeleteModal ───────────────────────────────────────────────────────────────

export function DeleteModal({ folder, onConfirm, onCancel }) {
  useInput((input, key) => {
    if (key.escape || input === 'n') { onCancel(); return; }
    if (key.return || input === 'y') onConfirm();
  });

  return (
    <Dialog title={`🗑  Delete  ${folder.name}`} titleColor="red" width={62}>
      <Text color="white">
        This will permanently delete the folder and all{' '}
        <Text bold color="red">{folder.totalItems}</Text> items in it.
      </Text>
      <Text color="yellow">This cannot be undone.</Text>
      <ButtonBar
        buttons={[
          { key: 'y', label: 'Delete permanently', color: 'red' },
          { key: 'n / Esc', label: 'Cancel', color: 'green' },
        ]}
      />
    </Dialog>
  );
}

// ── NewFolderModal ────────────────────────────────────────────────────────────

const ENVS = ['data', 'staging', 'devtest', 'wolf'];
const N_FIELDS = 6; // name=0  base=1  query=2  env=3  limit=4  checkout=5

export function NewFolderModal({ folders, onConfirm, onCancel, initialBase = null }) {
  const baseOpts = [
    { label: '(none)', value: null },
    ...folders.map(b => ({ label: folderLabel(b.name), value: b.name })),
  ];
  const initBaseIdx = initialBase
    ? Math.max(0, baseOpts.findIndex(o => o.value === initialBase))
    : 0;

  const [fieldIdx,   setField]    = useState(0);
  const [readyField, setReady]    = useState(0); // lags fieldIdx by one tick — prevents mount race
  const [name,       setName]     = useState('');
  const [baseIdx,    setBaseIdx]  = useState(initBaseIdx);
  const [query,      setQuery]    = useState('');
  const [queued,     setQueued]   = useState([]); // queries added chip-input style, run in order
  const [envIdx,     setEnvIdx]   = useState(0);
  const [limitIdx,   setLimitIdx] = useState(0); // index into QUERY_LIMIT_PRESETS — 0 = All
  const [doLoad, setDoLoad] = useState(true);
  const [error,      setError]    = useState(null);

  useEffect(() => { setReady(fieldIdx); }, [fieldIdx]);

  // Submitting from any field other than Query (e.g. after typing a query,
  // then Tab-ing to Env/Checkout without pressing Enter to queue it first)
  // must not silently drop whatever's still sitting in the Query field —
  // it's visibly there, so it has to count. Folds it in alongside whatever
  // was already queued via explicit Enter-to-add.
  const submitCreate = () => {
    if (!name.trim()) {
      // Was a silent no-op before — pressing Enter to submit (e.g. right after
      // queueing a query) looked like nothing happened at all. Jump to the
      // field that needs attention and say why, instead of staying inert.
      setError('Name is required');
      setField(0);
      return;
    }
    setError(null);
    const trimmed = query.trim();
    const limit = QUERY_LIMIT_PRESETS[limitIdx];
    onConfirm({
      name:    name.trim(),
      base:    baseOpts[baseIdx].value,
      queries: trimmed ? [...queued, { query: trimmed, limit }] : queued,
      env:     ENVS[envIdx],
      doLoad,
    });
  };

  // Chip-input on the Query field: Enter on non-empty text queues it (paired
  // with whatever Limit is currently selected, so each query can carry its
  // own cap) and clears the field; Enter on an already-empty field creates
  // the folder with whatever's queued (0 or more) — so "type, Enter, type,
  // Enter, ..., Enter" both builds the query list and creates, and a plain
  // Enter with nothing typed still creates a query-less folder as before.
  const submitQuery = (value) => {
    const trimmed = value.trim();
    if (trimmed) {
      setQueued(prev => [...prev, { query: trimmed, limit: QUERY_LIMIT_PRESETS[limitIdx] }]);
      setQuery('');
      return;
    }
    submitCreate();
  };

  useInput((input, key) => {
    if (key.escape) { onCancel(); return; }

    // Tab / Shift-Tab always navigate fields
    if (key.tab && !key.shift) { setField(f => (f + 1) % N_FIELDS); return; }
    if (key.shift && key.tab)  { setField(f => (f - 1 + N_FIELDS) % N_FIELDS); return; }

    // Up/down navigate fields when NOT in a text-input field
    if (fieldIdx !== 0 && fieldIdx !== 2) {
      if (key.downArrow) { setField(f => (f + 1) % N_FIELDS); return; }
      if (key.upArrow)   { setField(f => (f - 1 + N_FIELDS) % N_FIELDS); return; }
    }

    // Left / right change selection in base (1) and env (3)
    if (fieldIdx === 1) {
      if (key.leftArrow)  { setBaseIdx(i => Math.max(0, i - 1)); return; }
      if (key.rightArrow) { setBaseIdx(i => Math.min(baseOpts.length - 1, i + 1)); return; }
    }
    if (fieldIdx === 3) {
      if (key.leftArrow)  { setEnvIdx(i => Math.max(0, i - 1)); return; }
      if (key.rightArrow) { setEnvIdx(i => Math.min(ENVS.length - 1, i + 1)); return; }
    }
    if (fieldIdx === 4) {
      if (key.leftArrow)  { setLimitIdx(i => Math.max(0, i - 1)); return; }
      if (key.rightArrow) { setLimitIdx(i => Math.min(QUERY_LIMIT_PRESETS.length - 1, i + 1)); return; }
    }

    // Space toggles checkout
    if (fieldIdx === 5 && input === ' ') { setDoLoad(c => !c); return; }

    if (fieldIdx === 2) {
      // TextInput's own onSubmit already handles Enter once it's mounted
      // (readyField === 2) — only fall back to handling it here for the
      // one-tick window before it mounts, otherwise both fire.
      if (key.return && readyField !== 2) { submitQuery(query); return; }
      if (key.backspace && !query) { setQueued(prev => prev.slice(0, -1)); return; } // remove last queued
      return;
    }

    // Enter submits (name required)
    if (key.return) submitCreate();
  });

  const fc = fi => fieldIdx === fi ? 'cyan' : 'gray'; // field label color
  const enterLabel = fieldIdx === 2 && query.trim() ? 'Add query' : 'Create';

  return (
    <Dialog title="⊕  New Folder" titleColor="cyan" width={88}>
      {/* ── Name ── */}
      <Box>
        <Text color={fc(0)}>{'Name    '}</Text>
        {readyField === 0
          ? <TextInput value={name} onChange={v => { setName(v); if (error) setError(null); }} placeholder="my-folder" onSubmit={() => {}} />
          : <Text color={name ? 'white' : 'gray'}>{name || 'my-folder'}</Text>}
      </Box>
      {error && (
        <Box marginTop={1}>
          <Text color="red">✗ {error}</Text>
        </Box>
      )}

      {/* ── From (base branch) ── */}
      <Box marginTop={1}>
        <Text color={fc(1)}>{'From    '}</Text>
        {fieldIdx === 1 ? (
          <Box>
            <Text color="gray">◀  </Text>
            <Text color="cyan" bold>{baseOpts[baseIdx].label}</Text>
            <Text color="gray">  ▶</Text>
          </Box>
        ) : (
          <Text color={baseIdx === 0 ? 'gray' : 'white'}>{baseOpts[baseIdx].label}</Text>
        )}
      </Box>

      {/* ── Queries queued so far ── */}
      {queued.length > 0 && (
        <Box flexDirection="column" marginTop={1}>
          <Text color="gray">Queued to run in order:</Text>
          {queued.map((q, i) => (
            <Box key={i} paddingLeft={2}>
              <Text color="white">{i + 1}. {trunc(q.query, 54)}</Text>
              <Text color="gray">  (limit: {formatQueryLimit(q.limit)})</Text>
            </Box>
          ))}
        </Box>
      )}

      {/* ── Query ── */}
      <Box marginTop={1}>
        <Text color={fc(2)}>{'Query   '}</Text>
        {readyField === 2
          ? <TextInput value={query} onChange={setQuery} placeholder="?type=Donor&status=released" onSubmit={submitQuery} />
          : <Text color={query ? 'white' : 'gray'}>{query || '?type=Donor&status=released'}</Text>}
      </Box>

      {/* ── Env slider ── */}
      <Box marginTop={1}>
        <Text color={fc(3)}>{'Env     '}</Text>
        <Box gap={2}>
          {ENVS.map((e, i) => {
            const sel = i === envIdx;
            const foc = fieldIdx === 3;
            return (
              <Text key={e} bold={sel} color={sel && foc ? 'cyan' : sel ? 'white' : 'gray'}>
                {foc && sel ? `[ ${e} ]` : e}
              </Text>
            );
          })}
        </Box>
      </Box>

      {/* ── Limit slider ── */}
      <Box marginTop={1}>
        <Text color={fc(4)}>{'Limit   '}</Text>
        <Box gap={2}>
          {QUERY_LIMIT_PRESETS.map((lim, i) => {
            const sel = i === limitIdx;
            const foc = fieldIdx === 4;
            const label = formatQueryLimit(lim);
            return (
              <Text key={label} bold={sel} color={sel && foc ? 'cyan' : sel ? 'white' : 'gray'}>
                {foc && sel ? `[ ${label} ]` : label}
              </Text>
            );
          })}
        </Box>
      </Box>
      <Text color="gray">Applies to the next query you add — each queued query keeps its own limit.</Text>

      {/* ── Checkout toggle ── */}
      <Box marginTop={1}>
        <Text color={fc(5)}>{doLoad ? '[✓]' : '[ ]'}</Text>
        <Text color={fieldIdx === 5 ? 'white' : 'gray'}> Load after creating</Text>
      </Box>

      <ButtonBar buttons={[
        { key: 'Enter',     label: enterLabel,    color: 'green' },
        { key: 'Backspace', label: 'Remove last query', color: 'yellow' },
        { key: 'Tab',       label: 'Next field',  color: 'cyan'  },
        { key: 'Esc',       label: 'Cancel',      color: 'red'   },
      ]} />
    </Dialog>
  );
}

// ── MoveModal ─────────────────────────────────────────────────────────────────

export function MoveModal({ items, srcFolder, typeName, destinations, linkedPreview, onConfirm, onCancel }) {
  const [dstIdx, setDstIdx] = useState(0);
  const [includeLinked, setIncludeLinked] = useState(false);

  const linkedCount = linkedPreview ? [...linkedPreview.values()].reduce((n, arr) => n + arr.length, 0) : 0;
  const linkedTypeNames = linkedPreview ? [...linkedPreview.keys()] : [];

  useInput((input, key) => {
    if (key.escape || input === 'n') { onCancel(); return; }
    if (key.upArrow   || input === 'k') setDstIdx(i => Math.max(0, i - 1));
    if (key.downArrow || input === 'j') setDstIdx(i => Math.min(destinations.length - 1, i + 1));
    if (input === ' ' && linkedCount > 0) { setIncludeLinked(v => !v); return; }
    if (key.return || input === 'm') {
      if (destinations[dstIdx]) onConfirm(destinations[dstIdx].name, includeLinked);
    }
  });

  const visible = destinations.slice(0, 8);

  return (
    <Dialog
      title={`↗  Move ${items.length} item${items.length !== 1 ? 's' : ''} from ${folderLabel(srcFolder)}/${typeName}`}
      titleColor="yellow"
      width={70}
    >
      <Text color="gray">Items to move:</Text>
      {items.slice(0, 5).map(item => (
        <Box key={item.uuid} paddingLeft={2}>
          <Text color="white">
            {item.uuid.slice(0, 16)}…  {item.displayId}
          </Text>
        </Box>
      ))}
      {items.length > 5 && (
        <Box paddingLeft={2}>
          <Text color="gray">…and {items.length - 5} more</Text>
        </Box>
      )}

      <Box height={1} />
      {linkedCount > 0 ? (
        <Box flexDirection="column">
          <Text color={includeLinked ? 'green' : 'white'}>
            [{includeLinked ? 'x' : ' '}] (Space) Also copy {linkedCount} linked item{linkedCount !== 1 ? 's' : ''} found via UUID references ({linkedTypeNames.join(', ')})
          </Text>
          <Text color="gray">    These are COPIED into the destination, not moved - they stay in '{folderLabel(srcFolder)}' too, since other items there may still reference them.</Text>
        </Box>
      ) : (
        linkedPreview && <Text color="gray">No linked items found via UUID references in the other types here.</Text>
      )}

      <Box height={1} />
      <Text color="yellow">Destination folder  (↑↓ / jk to choose, Enter to move):</Text>

      {visible.map((f, i) => (
        <Box key={f.name} paddingLeft={2}>
          <Text
            bold={i === dstIdx}
            color={i === dstIdx ? 'green' : 'gray'}
          >
            {i === dstIdx ? '▶ ' : '  '}
            {folderLabel(f.name)}  [{f.totalItems}]
          </Text>
        </Box>
      ))}
      {destinations.length === 0 && (
        <Text color="red">  No other folders available</Text>
      )}

      <ButtonBar
        buttons={[
          { key: 'Enter / m', label: 'Move', color: 'green' },
          ...(linkedCount > 0 ? [{ key: 'Space', label: includeLinked ? 'Linked: on' : 'Linked: off', color: 'cyan' }] : []),
          { key: 'Esc / n', label: 'Cancel', color: 'red' },
        ]}
      />
    </Dialog>
  );
}

// ── DiffModal ─────────────────────────────────────────────────────────────────

export function DiffModal({ nameA, nameB, diff, onClose }) {
  useInput((input, key) => {
    if (key.escape || input === 'q' || key.return) onClose();
  });

  const hasChanges = diff.some(r => r.added > 0 || r.removed > 0);
  const visible = diff.slice(0, 18);

  return (
    <Dialog
      title={`⇄  Diff   ${nameA}   vs   ${nameB}`}
      titleColor="cyan"
      width={78}
    >
      {/* Column headers */}
      <Box paddingLeft={1}>
        <Text color="gray" bold>
          {'Type'.padEnd(34)}
          {'In A'.padStart(6)}
          {'In B'.padStart(6)}
          {' +Added'.padStart(8)}
          {'-Removed'.padStart(9)}
          {'  =Same'.padStart(7)}
        </Text>
      </Box>

      {visible.map(row => {
        const hasChange = row.added > 0 || row.removed > 0;
        const color = !hasChange ? 'gray' : row.removed > 0 && row.added === 0 ? 'red' : 'yellow';
        return (
          <Box key={row.type} paddingLeft={1}>
            <Text color={color}>
              {row.type.padEnd(34)}
              {String(row.countA).padStart(6)}
              {String(row.countB).padStart(6)}
              {(row.added > 0 ? `+${row.added}` : '—').padStart(8)}
              {(row.removed > 0 ? `-${row.removed}` : '—').padStart(9)}
              {String(row.same).padStart(7)}
            </Text>
          </Box>
        );
      })}

      {diff.length > 18 && (
        <Text color="gray">  … and {diff.length - 18} more types</Text>
      )}

      {!hasChanges && (
        <Box marginTop={1}>
          <Text color="green">✓ Folders are identical</Text>
        </Box>
      )}

      <ButtonBar buttons={[{ key: 'Esc / Enter', label: 'Close', color: 'cyan' }]} />
    </Dialog>
  );
}

// ── HistoryModal ──────────────────────────────────────────────────────────────
// Backups are taken automatically before every folder/item sync (see
// backupFolder in core.js) — this is the recovery interface for them.

export function HistoryModal({ folder, backups, onRestore, onCancel }) {
  const [idx, setIdx] = useState(0);

  useInput((input, key) => {
    if (key.escape || input === 'q') { onCancel(); return; }
    if (key.upArrow   || input === 'k') { setIdx(i => Math.max(0, i - 1)); return; }
    if (key.downArrow || input === 'j') { setIdx(i => Math.min(backups.length - 1, i + 1)); return; }
    if ((key.return || input === 'r') && backups[idx]) { onRestore(backups[idx]); return; }
  });

  const visible = backups.slice(0, 12);
  const label   = folderLabel(folder.name);

  return (
    <Dialog title={`⟲  Backup history — ${label}`} titleColor="cyan" width={80}>
      <Text color="gray">Taken automatically before every folder sync (f) and item sync (f).</Text>
      <Box height={1} />

      {backups.length === 0 && (
        <Text color="gray">No backups yet for this folder — sync it once to start building history.</Text>
      )}

      {visible.map((b, i) => {
        const isSel = i === idx;
        const fromWorkingCopy = b.target !== folder.name;
        return (
          <Box key={`${b.target}:${b.id}`} paddingLeft={1}>
            <Text bold={isSel} color={isSel ? 'green' : 'gray'}>
              {isSel ? '▶ ' : '  '}
              {new Date(b.ts).toLocaleString().padEnd(24)}
            </Text>
            <Text color={isSel ? 'white' : 'gray'}>
              {trunc(b.reason, 44)}{fromWorkingCopy ? ' [working copy]' : ''}
            </Text>
          </Box>
        );
      })}
      {backups.length > 12 && (
        <Box paddingLeft={1}><Text color="gray">…and {backups.length - 12} more</Text></Box>
      )}

      <Box height={1} />
      <Text color="yellow">Restoring backs up the current state first, then replaces the folder's files.</Text>

      <ButtonBar buttons={[
        { key: '↑↓ / jk',   label: 'Choose',  color: 'cyan' },
        { key: 'Enter / r', label: 'Restore', color: 'green' },
        { key: 'Esc / q',   label: 'Cancel',  color: 'red' },
      ]} />
    </Dialog>
  );
}

// ── QueryDetailModal ──────────────────────────────────────────────────────────
// Overview truncates a long tracking query to fit its row — this shows the
// untruncated text, wrapped across as many lines as it needs instead of
// clipped to one.

export function QueryDetailModal({ folder, env, query, onClose }) {
  useInput((input, key) => {
    if (key.escape || input === 'q') onClose();
  });

  const label = folderLabel(folder.name);

  return (
    <Dialog title={`Query — ${label}`} titleColor="cyan" width={80}>
      {env && env.length > 0 && (
        <>
          <Text color="gray">Env(s): <Text color="white">{env.join(', ')}</Text></Text>
          <Box height={1} />
        </>
      )}
      <Text color="white">{query || '—'}</Text>
      <ButtonBar buttons={[{ key: 'Esc / q', label: 'Close', color: 'cyan' }]} />
    </Dialog>
  );
}

// ── ValidationModal ───────────────────────────────────────────────────────────
// Full detail for both validation tiers (see core.js: checkSchemaValidationAsync,
// runFullValidationAsync) — the fast automatic schema check, and the on-demand
// Postgres-backed full dry-run, each independently re-runnable from here.

const VALIDATION_GLYPH = {
  checking: { text: '~', color: 'yellow', label: 'Checking…' },
  stale:    { text: '↻', color: 'yellow', label: 'Stale (portal schemas changed since this was last checked)' },
  ok:       { text: '✓', color: 'green',  label: 'OK' },
  error:    { text: '✗', color: 'red',    label: 'Failed' },
};

function versionLabel(version) {
  if (!version?.sha) return '—';
  return version.sha + (version.dirty ? ' (dirty working tree)' : '');
}

function ValidationErrorList({ errors }) {
  if (!errors || errors.length === 0) return null;
  const visible = errors.slice(0, 8);
  return (
    <Box flexDirection="column" paddingLeft={2}>
      {visible.map((e, i) => (
        <Text key={i} color="red" wrap="truncate-end">
          {trunc(`${e.type ? `${e.type}${e.uuid ? `/${e.uuid}` : ''}: ` : ''}${e.message}`, 90)}
        </Text>
      ))}
      {errors.length > visible.length && (
        <Text color="gray">…and {errors.length - visible.length} more</Text>
      )}
    </Box>
  );
}

export function ValidationModal({ folder, schemaResult, fullResult, fullLines, portalVersion, onRerunSchema, onRunFull, onCancelFull, onClose }) {
  const fullRunning = fullResult && fullResult.done === false;

  useInput((input, key) => {
    if (key.escape || input === 'q') { onClose(); return; }
    if (input === 's' && schemaResult?.status !== 'checking') { onRerunSchema(); return; }
    if (input === 'f' && !fullRunning) { onRunFull(); return; }
    if (input === 'x' && fullRunning) { onCancelFull(); return; }
  });

  const label = folderLabel(folder.name);
  const schemaGlyph = VALIDATION_GLYPH[schemaResult?.status] ?? { text: '?', color: 'gray', label: 'Never checked' };
  const schemaCheckedLine = schemaResult?.version
    ? `checked against ${versionLabel(schemaResult.version)}${schemaResult.checked_at ? `, ${new Date(schemaResult.checked_at).toLocaleString()}` : ''}`
    : null;

  const fullStatusLabel = !fullResult
    ? 'Never run'
    : fullRunning
    ? 'Running…'
    : fullResult.status === 'unavailable'
    ? 'Unavailable'
    : fullResult.status === 'ok'
    ? 'OK'
    : 'Failed';
  const fullStatusColor = !fullResult
    ? 'gray'
    : fullRunning
    ? 'yellow'
    : fullResult.status === 'ok'
    ? 'green'
    : fullResult.status === 'unavailable'
    ? 'gray'
    : 'red';
  const fullCheckedLine = fullResult?.version && !fullRunning
    ? `checked against ${versionLabel(fullResult.version)}${fullResult.checked_at ? `, ${new Date(fullResult.checked_at).toLocaleString()}` : ''}`
    : null;

  return (
    <Dialog title={`Validation — ${label}`} titleColor="cyan" width={92}>
      {portalVersion && (
        <>
          <Text color="gray">Portal checkout currently at {versionLabel(portalVersion)}.</Text>
          <Box height={1} />
        </>
      )}

      <Text bold color="white">Schema check <Text color="gray">(fast, automatic — startup + after every edit)</Text></Text>
      <Box>
        <Text color={schemaGlyph.color} bold>{schemaGlyph.text} </Text>
        <Text color={schemaGlyph.color}>{schemaGlyph.label}</Text>
      </Box>
      {schemaCheckedLine && <Text color="gray" wrap="truncate-end">{schemaCheckedLine}</Text>}
      <ValidationErrorList errors={schemaResult?.errors} />

      <Box height={1} />
      <Text bold color="white">Full dry-run <Text color="gray">(Postgres-backed, on demand — the real loader's validate_only mode)</Text></Text>
      <Text color={fullStatusColor}>{fullStatusLabel}</Text>
      {fullCheckedLine && <Text color="gray" wrap="truncate-end">{fullCheckedLine}</Text>}
      {!fullRunning && fullResult?.status === 'unavailable' && fullResult.unavailableReason && (
        <Text color="gray">{fullResult.unavailableReason}</Text>
      )}
      {fullRunning && (fullLines?.length > 0) && (
        <Box flexDirection="column" paddingLeft={2}>
          {fullLines.slice(-8).map((line, i) => (
            <Text key={i} color="gray" wrap="truncate-end">{trunc(line, 88)}</Text>
          ))}
        </Box>
      )}
      {!fullRunning && <ValidationErrorList errors={fullResult?.errors} />}

      <ButtonBar buttons={[
        ...(schemaResult?.status !== 'checking' ? [{ key: 's', label: 'Re-check schema', color: 'cyan' }] : []),
        ...(fullRunning
          ? [{ key: 'x', label: 'Cancel full dry-run', color: 'red' }]
          : [{ key: 'f', label: 'Run full dry-run', color: 'cyan' }]),
        { key: 'Esc / q', label: 'Close', color: 'gray' },
      ]} />
    </Dialog>
  );
}

// ── HelpModal ─────────────────────────────────────────────────────────────────

function buildHelpRows(bindings) {
  const b = (action) => '  ' + bindingLabel(bindings?.[action] ?? DEFAULT_BINDINGS[action]);
  const selKey  = bindingLabel(bindings?.selectItem  ?? DEFAULT_BINDINGS.selectItem);
  const loadKey = bindingLabel(bindings?.load        ?? DEFAULT_BINDINGS.load);
  return [
    ['Navigation', ''],
    ['  ↑↓ / jk',      'Move within the focused panel'],
    ['  Tab / l',       'Move focus: Folders → Types → Items'],
    ['  Shift+Tab / h', 'Move focus in reverse'],
    ['', ''],
    ['Folders panel (left)', ''],
    [b('toggleFolders'),                  'Show / hide the folder list (auto-hides once focus leaves this panel)'],
    ['  Enter',                           'While hidden and focused here: show the folder list'],
    [b('newFolder'),                      'Create new inserts folder'],
    [b('newEmptyFolder'),                 'Create new inserts folder, defaulting to an empty base'],
    [b('rename'),                         'Rename selected folder'],
    [`  ${loadKey} / ${selKey}`,          'Load selected folder into working copy'],
    [b('snapshot'),                       'Snapshot — copy current working state to new folder'],
    [b('diff'),                           'Diff selected folder vs loaded folder'],
    [b('deleteFolder'),                   'Delete selected folder (with confirmation)'],
    [b('exportAnon'),                     'Export a de-identified copy to ~/smaht-im-exports/'],
    [b('viewHistory'),                    'View backup history for selected folder — restore any prior state'],
    [b('copyClipboard'),                  'Copy every item in the folder (or all selected folders) to the clipboard as JSON'],
    [b('rangeSelect'),                    'Mark range start / select every folder between there and here'],
    ['', ''],
    ['Types panel (top-right)', ''],
    [b('copyClipboard'),                  'Copy every item in the highlighted type to the clipboard as JSON'],
    [b('editFile'),                       'Open the highlighted type\'s JSON file in $EDITOR (also works from Items)'],
    ['', ''],
    ['Items panel (bottom-right)', ''],
    [`  ${selKey}`,                       'Toggle item selection (multi-select)'],
    [b('moveItems'),                      'Move selected items to another folder'],
    ['  a / b',                           'Move selected items to right after / before the highlighted item (same type)'],
    [b('copyClipboard'),                  'Copy selected items (or the highlighted one) to the clipboard as JSON'],
    [b('rangeSelect'),                    'Mark range start / select every item between there and here'],
    [b('selectAll'),                      'Select all items in the current type'],
    [b('sync'),                           'Refresh highlighted item from portal'],
    ['  Enter',                           'View highlighted item as a JSON tree — closes when focus leaves Items'],
    ['', ''],
    ['Item detail panel (Tab/l to enter, once open)', ''],
    ['  ↑↓ / jk',                          'Move within the JSON tree'],
    ['  Enter / Space',                    'Expand / collapse the highlighted node'],
    ['  c',                                'Collapse every node'],
    ['  z',                                'Open the same view full-screen (z or Esc to close it)'],
    [b('editFile'),                       'Open this type\'s JSON file in $EDITOR (side panel or full-screen)'],
    ['  Esc',                              'Close and return to Items'],
    ['  Esc',                             'Clear all selections'],
    ['', ''],
    ['Remote tracking', ''],
    [b('sync') + ' (folders)',            'Sync folder — re-pull from portal (backs up current state first)'],
    [b('setQuery'),                       'Set tracking query for selected folder'],
    [b('viewQuery'),                      'View the selected folder\'s full tracking query (Overview truncates long ones)'],
    [b('pullMore'),                       'Pull more into folder via one or more queries run in order (tracking unchanged, no backup)'],
    ['', ''],
    ['Validation', ''],
    [b('validate'),                       'View validation status for selected folder; re-run the schema check or a full dry-run'],
    ['', ''],
    ['Sync results & recovery', ''],
    ['  (automatic)',                     'A folder/item sync with real changes opens a "what changed" report'],
    [b('viewHistory'),                    'Browse and restore backups taken before each sync'],
    [b('viewPull'),                       'View full scrollable output of the current/last pull or sync'],
    [b('cancelPull'),                     'Cancel an in-progress pull or sync'],
    ['', ''],
    ['Global', ''],
    [b('search'),                         'Find an item by (partial) uuid in the loaded folder, jumps straight to it'],
    [b('expandLog'),                      'Open scrollable error log (this session)'],
    [b('viewFullLog'),                    'View the full persisted log file (~/.smaht-im/imc.log)'],
    [b('refresh'),                        'Refresh all folders from disk'],
    [b('help'),                           'Toggle this help'],
    [b('editKeys'),                       'Edit keybindings'],
    [b('quit'),                           'Quit'],
  ];
}

export function HelpModal({ bindings, onClose }) {
  const helpKey = bindings?.help?.key ?? '?';
  useInput((input, key) => {
    if (key.escape || input === 'q' || input === helpKey) onClose();
  });

  const rows = buildHelpRows(bindings);

  return (
    <Dialog title="? Keyboard Shortcuts" titleColor="magenta" width={62}>
      {rows.map(([key, desc], i) => (
        <Box key={i}>
          {key === '' ? (
            <Box height={1} />
          ) : desc === '' ? (
            <Text bold color="magenta">{key}</Text>
          ) : (
            <Box>
              <Text color="cyan">{key.padEnd(16)}</Text>
              <Text color="white">{desc}</Text>
            </Box>
          )}
        </Box>
      ))}
      <ButtonBar buttons={[{ key: 'Esc / q', label: 'Close', color: 'magenta' }]} />
    </Dialog>
  );
}

// ── LogViewer (shared by ErrorLogModal + FullLogModal) ────────────────────────

/** Layout numbers shared by both log modals — kept in one place so they don't drift apart. */
function useLogLayout(extraChromeRows = 0) {
  const { stdout } = useStdout();
  const termHeight = stdout?.rows ?? 40;
  const termWidth  = stdout?.columns ?? 120;

  const width     = Math.min(140, Math.max(70, termWidth - 6));
  const textWidth = width - 8; // border(2) + paddingX(2*2) + margin

  // border(2) + title(1) + spacer(1) + count line(1) + ButtonBar(2)
  const chromeRows = 7 + extraChromeRows;
  const maxRows    = Math.max(5, termHeight - 4 - chromeRows);

  return { width, textWidth, maxRows };
}

function LogViewer({ width, textWidth, maxRows, title, titleColor, lines, renderLine, header, footerNote, closeKey, onClose }) {
  const [offset, setOffset] = useState(() => Math.max(0, lines.length - maxRows));
  const maxOffset = Math.max(0, lines.length - maxRows);
  const clamped   = Math.max(0, Math.min(offset, maxOffset));

  useInput((input, key) => {
    if (key.escape || input === 'q' || input === closeKey) { onClose(); return; }
    if (key.upArrow   || input === 'k') { setOffset(o => Math.max(0, o - 1)); return; }
    if (key.downArrow || input === 'j') { setOffset(o => Math.min(maxOffset, o + 1)); return; }
    if (input === 'g') { setOffset(0); return; }
    if (input === 'G') { setOffset(maxOffset); return; }
  });

  const visible = lines.slice(clamped, clamped + maxRows);

  return (
    <Dialog title={title} titleColor={titleColor} width={width}>
      {header}

      {lines.length === 0 && !header && (
        <Text color="gray">No entries</Text>
      )}

      {visible.map((line, i) => (
        <Box key={clamped + i}>{renderLine(line, textWidth)}</Box>
      ))}

      <Box marginTop={1}>
        <Text color="gray">
          {lines.length > 0
            ? `Line ${clamped + 1}-${Math.min(clamped + maxRows, lines.length)} of ${lines.length}   `
            : ''}
          {footerNote}
        </Text>
      </Box>

      <ButtonBar buttons={[
        { key: '↑↓ / jk', label: 'Scroll',      color: 'cyan' },
        { key: 'g / G',   label: 'Top / bottom', color: 'cyan' },
        { key: `Esc / q / ${closeKey}`, label: 'Close', color: 'gray' },
      ]} />
    </Dialog>
  );
}

function renderErrorLine(text, textWidth) {
  const isCmd = text.startsWith('$ ');
  return isCmd
    ? <Text color="cyan">{trunc(text, textWidth)}</Text>
    : <><Text color="red">✗ </Text><Text color="white">{trunc(text, textWidth - 2)}</Text></>;
}

// ── ErrorLogModal ─────────────────────────────────────────────────────────────
// Session-scoped: the in-memory errorLog (capped at 50 entries, lost on quit).

export function ErrorLogModal({ errors, pulling, expandKey, viewFullLogKey, onClose }) {
  const { width, textWidth, maxRows } = useLogLayout(pulling ? 1 : 0);
  const errCount   = errors.filter(e => !e.startsWith('$ ')).length;
  const hasRealErr = errCount > 0;

  const header = pulling ? (
    <Box>
      <Spinner />
      <Text color="yellow">{trunc(pulling, textWidth - 2)}</Text>
    </Box>
  ) : null;

  return (
    <LogViewer
      width={width} textWidth={textWidth} maxRows={maxRows}
      title={hasRealErr ? `✗  Error Log (${errCount})` : ' Log'}
      titleColor={hasRealErr ? 'red' : 'gray'}
      lines={errors}
      renderLine={renderErrorLine}
      header={header}
      footerNote={`[${viewFullLogKey}] full persisted log — ${LOG_FILE}`}
      closeKey={expandKey}
      onClose={onClose}
    />
  );
}

// ── FullLogModal ──────────────────────────────────────────────────────────────
// Reads the persisted file directly — up to 500 lines, survives across restarts.

const STAMP_RE = /^(\[[^\]]+\]\s)(.*)$/;

function renderFullLogLine(line, textWidth) {
  const m = line.match(STAMP_RE);
  const stamp = m ? m[1] : '';
  const rest  = m ? m[2] : line;
  const restWidth = Math.max(8, textWidth - stamp.length);
  const isCmd = rest.startsWith('$ ');
  return (
    <>
      <Text color="gray">{stamp}</Text>
      {isCmd
        ? <Text color="cyan">{trunc(rest, restWidth)}</Text>
        : <><Text color="red">✗ </Text><Text color="white">{trunc(rest, restWidth - 2)}</Text></>}
    </>
  );
}

export function FullLogModal({ lines, viewKey, onClose }) {
  const { width, textWidth, maxRows } = useLogLayout(0);

  return (
    <LogViewer
      width={width} textWidth={textWidth} maxRows={maxRows}
      title={` Full Log — ${lines.length} line${lines.length !== 1 ? 's' : ''} `}
      titleColor="cyan"
      lines={lines}
      renderLine={renderFullLogLine}
      footerNote={`${LOG_FILE} — capped at the most recent 500 lines`}
      closeKey={viewKey}
      onClose={onClose}
    />
  );
}

// ── PullLogModal ──────────────────────────────────────────────────────────────
// Full scrollable output for an in-flight or just-finished pull/sync (see
// spawnUpdateInsertsAsync in core.js). Session-scoped, like ErrorLogModal —
// not persisted, since the full command output isn't meant to be a durable log.

export function PullLogModal({ pull, lines, cancelKey, viewKey, onCancel, onClose }) {
  const { width, textWidth, maxRows } = useLogLayout(1);

  useInput((input) => {
    if (!pull.done && input === cancelKey) onCancel();
  });

  const statusLabel = pull.done ? (pull.killed ? 'Cancelled' : pull.success ? 'Done' : 'Failed') : 'Running';
  const statusColor = pull.done ? (pull.success ? 'green' : 'red') : 'yellow';

  const header = (
    <Box>
      {!pull.done && <Spinner />}
      <Text color={statusColor}>{statusLabel} — {trunc(pull.cmd ?? '', textWidth - statusLabel.length - 4)}</Text>
    </Box>
  );

  return (
    <LogViewer
      width={width} textWidth={textWidth} maxRows={maxRows}
      title={` Pull/Sync — ${folderLabel(pull.target)} `}
      titleColor={statusColor}
      lines={lines}
      renderLine={(line, w) => <Text color="white">{trunc(line, w)}</Text>}
      header={header}
      footerNote={!pull.done ? `[${cancelKey}] cancel` : ''}
      closeKey={viewKey}
      onClose={onClose}
    />
  );
}

// ── ItemDetailModal ───────────────────────────────────────────────────────────
// Full-screen version of ItemDetailPanel (Panels.jsx) — same component, same
// selectedIdx/collapsed props from App.jsx (so scroll position and collapse
// state carry over exactly as they were in the side panel), just bigger and
// always focused. Opening/closing this never touches viewDetail/focus — it's
// a read-only overlay on top of whatever the side panel already had going.

export function ItemDetailModal({ item, width, height, selectedIdx, onSelect, collapsed, onCollapsedChange, onClose, onEdit, editKey }) {
  useInput((input, key) => {
    if (key.escape || input === 'z') { onClose(); return; }
    if (onEdit && input === editKey) onEdit();
  });

  return (
    <ItemDetailPanel
      item={item}
      width={width}
      height={height}
      isFocused
      inModal
      selectedIdx={selectedIdx}
      onSelect={onSelect}
      collapsed={collapsed}
      onCollapsedChange={onCollapsedChange}
      editKey={onEdit ? editKey : null}
    />
  );
}

// ── KeybindingsModal ──────────────────────────────────────────────────────────

export function KeybindingsModal({ bindings, onSave, onCancel }) {
  const [local, setLocal] = useState(() =>
    Object.fromEntries(Object.entries(bindings).map(([k, v]) => [k, { ...v }])),
  );
  const entries = Object.entries(local);
  const [cursor,    setCursor]    = useState(0);
  const [capturing, setCapturing] = useState(false);
  const [error,     setError]     = useState(null);

  useInput((input, key) => {
    if (capturing) {
      if (key.escape) { setCapturing(false); setError(null); return; }

      const captured = captureKey(input, key);
      if (!captured) {
        setError('That key is reserved (Esc/Enter/Tab/Arrows) and cannot be bound.');
        return;
      }

      const [action] = entries[cursor];
      const collision = findCollision(local, action, captured.key, captured.ctrl);
      if (collision) {
        const [colAction] = collision;
        const colLabel = DEFAULT_BINDINGS[colAction]?.label ?? colAction;
        setError(`"${bindingLabel(captured)}" is already used by "${colLabel}". Choose a different key.`);
        return;
      }

      setLocal(prev => ({
        ...prev,
        [action]: { ...prev[action], key: captured.key, ctrl: captured.ctrl },
      }));
      setCapturing(false);
      setError(null);
      return;
    }

    // List mode
    if (key.escape)                           { onCancel(); return; }
    if (input === 's')                        { onSave(local); return; }
    if (key.upArrow   || input === 'k')       { setCursor(c => Math.max(0, c - 1)); setError(null); return; }
    if (key.downArrow || input === 'j')       { setCursor(c => Math.min(entries.length - 1, c + 1)); setError(null); return; }
    if (key.return)                           { setCapturing(true); setError(null); return; }
    if (input === 'R') {
      setLocal(Object.fromEntries(
        Object.entries(DEFAULT_BINDINGS).map(([k, v]) => [k, { ...v }]),
      ));
      setError(null);
      return;
    }
  });

  return (
    <Dialog title="⌨  Keybindings" titleColor="magenta" width={66}>
      {entries.map(([action, binding], i) => {
        const isActive = i === cursor;
        const label = DEFAULT_BINDINGS[action]?.label ?? action;
        return (
          <Box key={action}>
            <Text bold={isActive} color={isActive ? 'cyan' : 'gray'}>
              {isActive ? '▶ ' : '  '}
              {label.padEnd(24)}
            </Text>
            <Text bold={isActive} color={isActive && capturing ? 'yellow' : isActive ? 'white' : 'white'}>
              {isActive && capturing
                ? ' [ press a key… ]'
                : (' ' + bindingLabel(binding)).padEnd(14)}
            </Text>
          </Box>
        );
      })}

      {error ? (
        <Box marginTop={1}>
          <Text color="red">✗ {error}</Text>
        </Box>
      ) : (
        <Box marginTop={1}>
          <Text color="gray">
            {capturing
              ? 'Press any key to bind (Esc to cancel)'
              : 'Enter to rebind  ·  R to reset defaults  ·  s to save & close  ·  Esc to cancel'}
          </Text>
        </Box>
      )}

      <ButtonBar buttons={[
        { key: 'Enter', label: 'Rebind',          color: capturing ? 'yellow' : 'green' },
        { key: 'R',     label: 'Reset defaults',  color: 'yellow' },
        { key: 's',     label: 'Save & close',    color: 'green' },
        { key: 'Esc',   label: 'Cancel',          color: 'red' },
      ]} />
    </Dialog>
  );
}

// ── SyncFolderModal ───────────────────────────────────────────────────────────

export function SyncFolderModal({ folder, onConfirm, onCancel }) {
  useInput((input, key) => {
    if (key.escape || input === 'n') { onCancel(); return; }
    if (key.return || input === 'y') onConfirm();
  });

  const label = folderLabel(folder.name);

  return (
    <Dialog title={`↓  Sync '${label}' from portal`} titleColor="yellow" width={62}>
      <Text color="gray">Re-pull all tracked types into this folder.</Text>
      <Text color="gray">
        {folder.isActive
          ? 'This folder is currently loaded — the working copy is refreshed too.'
          : 'Other folders are not changed.'}
      </Text>
      <Box height={1} />
      <Text color="white">Folder: <Text bold color="yellow">{label}</Text></Text>
      <Text color="white">Items:  <Text color="gray">{folder.totalItems}</Text></Text>
      <Box height={1} />
      <Text color="gray">The current state is backed up first — restore it anytime via H.</Text>
      <ButtonBar buttons={[
        { key: 'Enter / y', label: 'Sync', color: 'yellow' },
        { key: 'Esc / n',   label: 'Cancel', color: 'red' },
      ]} />
    </Dialog>
  );
}

// ── SyncItemModal ─────────────────────────────────────────────────────────────

export function SyncItemModal({ item, typeName, folderName, env, onConfirm, onCancel }) {
  useInput((input, key) => {
    if (key.escape || input === 'n') { onCancel(); return; }
    if (key.return || input === 'y') onConfirm();
  });

  return (
    <Dialog title="↓  Refresh item from portal" titleColor="cyan" width={66}>
      <Row label="UUID:"   value={item.uuid} />
      <Row label="ID:"     value={item.displayId} />
      <Row label="Type:"   value={typeName} />
      <Row label="Folder:" value={folderLabel(folderName)} />
      <Row label="Env:"    value={env} />
      <Box height={1} />
      <Text color="gray">Fetches the latest version of this item and replaces the local copy.</Text>
      <Text color="gray">The current state is backed up first — restore it anytime via H.</Text>
      <ButtonBar buttons={[
        { key: 'Enter / y', label: 'Refresh', color: 'cyan' },
        { key: 'Esc / n',   label: 'Cancel', color: 'red' },
      ]} />
    </Dialog>
  );
}

// ── ItemSyncResultModal ───────────────────────────────────────────────────────
// Shown right after a single-item sync — a field-level "what changed" report,
// since UUID-set tracking can't tell you an item's contents changed underneath you.

function fmtFieldValue(v) {
  if (v === undefined) return '(absent)';
  if (v === null) return 'null';
  if (typeof v === 'string') return v;
  return JSON.stringify(v);
}

export function ItemSyncResultModal({ item, changes, onClose }) {
  useInput((input, key) => {
    if (key.escape || input === 'q' || key.return) onClose();
  });

  const visible = changes.slice(0, 12);

  return (
    <Dialog title={`↓  Item synced — ${item.displayId}`} titleColor="cyan" width={80}>
      <Text color="gray">UUID: {item.uuid}</Text>
      <Box height={1} />
      {changes.length === 0 ? (
        <Text color="green">✓ No field changes — the local copy already matched the portal.</Text>
      ) : (
        <>
          <Text color="gray" bold>{changes.length} field{changes.length !== 1 ? 's' : ''} changed:</Text>
          {visible.map(c => (
            <Box key={c.field} flexDirection="column" marginTop={1}>
              <Text bold color="white">{c.field}</Text>
              <Box paddingLeft={2}>
                <Text color="red">- {trunc(fmtFieldValue(c.before), 90)}</Text>
              </Box>
              <Box paddingLeft={2}>
                <Text color="green">+ {trunc(fmtFieldValue(c.after), 90)}</Text>
              </Box>
            </Box>
          ))}
          {changes.length > 12 && (
            <Box marginTop={1}><Text color="gray">…and {changes.length - 12} more fields</Text></Box>
          )}
        </>
      )}
      <ButtonBar buttons={[{ key: 'Esc / Enter', label: 'Close', color: 'cyan' }]} />
    </Dialog>
  );
}

// ── SetQueryModal ─────────────────────────────────────────────────────────────

const TRACKING_ENVS = ['data', 'staging', 'devtest', 'wolf'];

const SET_QUERY_N_FIELDS = 3; // env=0  limit=1  query=2

export function SetQueryModal({ folder, onConfirm, onCancel }) {
  const [fieldIdx, setField]  = useState(0);
  const [ready,    setReady]  = useState(0);
  const [envIdx,   setEnvIdx] = useState(0);
  const [limitIdx, setLimitIdx] = useState(0); // index into QUERY_LIMIT_PRESETS — 0 = All
  const [query,    setQuery]  = useState('');

  useEffect(() => { setReady(fieldIdx); }, [fieldIdx]);

  const confirm = (q) => {
    if (!q.trim()) return;
    onConfirm({ env: TRACKING_ENVS[envIdx], query: q.trim(), limit: QUERY_LIMIT_PRESETS[limitIdx] });
  };

  useInput((input, key) => {
    if (key.escape) { onCancel(); return; }
    if (key.tab && !key.shift) { setField(f => (f + 1) % SET_QUERY_N_FIELDS); return; }
    if (key.shift && key.tab)  { setField(f => (f - 1 + SET_QUERY_N_FIELDS) % SET_QUERY_N_FIELDS); return; }
    if (fieldIdx === 0) {
      if (key.leftArrow)  { setEnvIdx(i => Math.max(0, i - 1)); return; }
      if (key.rightArrow) { setEnvIdx(i => Math.min(TRACKING_ENVS.length - 1, i + 1)); return; }
      if (key.downArrow)  { setField(1); return; }
    }
    if (fieldIdx === 1) {
      if (key.leftArrow)  { setLimitIdx(i => Math.max(0, i - 1)); return; }
      if (key.rightArrow) { setLimitIdx(i => Math.min(QUERY_LIMIT_PRESETS.length - 1, i + 1)); return; }
      if (key.downArrow)  { setField(2); return; }
    }
    if (fieldIdx === 2 && key.return) confirm(query);
  });

  const fc = fi => fieldIdx === fi ? 'cyan' : 'gray';

  return (
    <Dialog title={`⊙  Set tracking query — '${folderLabel(folder.name)}'`} titleColor="cyan" width={72}>
      <Text color="gray">
        Sets the portal query used for remote staleness checks and syncing.
      </Text>
      <Box height={1} />

      {/* Env slider */}
      <Box>
        <Text color={fc(0)}>{'Env    '}</Text>
        <Box gap={2}>
          {TRACKING_ENVS.map((e, i) => {
            const sel = i === envIdx;
            const foc = fieldIdx === 0;
            return (
              <Text key={e} bold={sel} color={sel && foc ? 'cyan' : sel ? 'white' : 'gray'}>
                {foc && sel ? `[ ${e} ]` : e}
              </Text>
            );
          })}
        </Box>
      </Box>

      {/* Limit slider */}
      <Box marginTop={1}>
        <Text color={fc(1)}>{'Limit  '}</Text>
        <Box gap={2}>
          {QUERY_LIMIT_PRESETS.map((lim, i) => {
            const sel = i === limitIdx;
            const foc = fieldIdx === 1;
            const label = formatQueryLimit(lim);
            return (
              <Text key={label} bold={sel} color={sel && foc ? 'cyan' : sel ? 'white' : 'gray'}>
                {foc && sel ? `[ ${label} ]` : label}
              </Text>
            );
          })}
        </Box>
      </Box>
      {limitIdx > 0 && (
        <Text color="gray">
          Pulls up to {formatQueryLimit(QUERY_LIMIT_PRESETS[limitIdx])} at first; once this folder has that many, syncing (n) only refreshes them — it won't pull more in.
        </Text>
      )}

      {/* Query input */}
      <Box marginTop={1}>
        <Text color={fc(2)}>{'Query  '}</Text>
        {ready === 2
          ? <TextInput value={query} onChange={setQuery} placeholder="?type=FileSet&status=open" onSubmit={confirm} />
          : <Text color={query ? 'white' : 'gray'}>{query || '?type=FileSet&status=open'}</Text>}
      </Box>

      <ButtonBar buttons={[
        { key: 'Enter', label: 'Save', color: 'green' },
        { key: 'Tab',   label: 'Next field', color: 'cyan' },
        { key: 'Esc',   label: 'Cancel', color: 'red' },
      ]} />
    </Dialog>
  );
}

// ── SearchModal ────────────────────────────────────────────────────────────────
// Jump straight to an item by (partial) uuid, across every folder, see
// findItemsByUuidAcrossFolders in core.js for why this is scoped to
// uuid-only rather than a general field search. Deliberately minimal until
// there's something to show: no description text, no field label, just the
// input and its placeholder, so it reads at a glance as "type a uuid".
// Results (a real list, not just a count) only take over the modal once a
// query exists, marking which ones are already in the currently loaded
// folder (the same ● convention FolderPanel's own row list uses) since
// that's usually the one that actually matters for a deploy1/deploy2
// validation failure, even though every folder is searched.

const SEARCH_MAX_VISIBLE = 8;
const SEARCH_COL_FOLDER = 16;
const SEARCH_COL_TYPE   = 12;

/**
 * Split `text` into [before, match, after] around the first case-insensitive
 * occurrence of `query`, so the caller can render the matched part styled
 * differently from the rest. Falls back to [text, '', ''] if not found,
 * shouldn't happen for a uuid that findItemsByUuid* already matched this
 * same query against, but this is a display helper, not the matcher itself,
 * so it stays defensive rather than assuming its caller's invariant holds.
 */
function splitAtMatch(text, query) {
  const q = query.trim();
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (!q || idx === -1) return [text, '', ''];
  return [text.slice(0, idx), text.slice(idx, idx + q.length), text.slice(idx + q.length)];
}

export function SearchModal({ folders, onConfirm, onCancel }) {
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const results = query.trim() ? findItemsByUuidAcrossFolders(folders, query) : [];
  const clampedIdx = Math.min(selectedIdx, Math.max(0, results.length - 1));

  // A new/changed query invalidates whatever was highlighted before, always
  // restart at the top match rather than pointing at a now-unrelated row.
  useEffect(() => { setSelectedIdx(0); }, [query]);

  useInput((input, key) => {
    if (key.escape) { onCancel(); return; }
    if (key.upArrow)   { setSelectedIdx(i => Math.max(0, i - 1)); return; }
    if (key.downArrow) { setSelectedIdx(i => Math.min(results.length - 1, i + 1)); return; }
    if (key.return) {
      const picked = results[clampedIdx];
      if (picked) onConfirm(picked);
    }
  });

  // Scrolls to follow clampedIdx, same windowing FolderPanel/TypePanel/
  // ItemsPanel already use, rather than a flat slice(0, N): a flat slice
  // only ever shows the first SEARCH_MAX_VISIBLE rows, so once the cursor
  // moved past the last of those, it pointed at a row that was never
  // rendered at all, the highlight had nothing to attach to and just
  // vanished. `i` inside the map below is an index into `visible`, not
  // `results`, so the cursor check has to compare against `i + offset`.
  const { slice: visible, offset } = visibleWindow(results, clampedIdx, SEARCH_MAX_VISIBLE);

  return (
    <Dialog title="/  Search" titleColor="cyan" width={86}>
      <TextInput
        value={query}
        onChange={setQuery}
        placeholder="Search by uuid…"
      />
      {query.trim() && (
        <Box flexDirection="column" marginTop={1}>
          {visible.length === 0 && <Text color="red">No matching items</Text>}
          {visible.map((m, i) => {
            const isCursor = (i + offset) === clampedIdx;
            // Underlined, not bolded: the cursor row is already fully bold
            // (see `bold={isCursor}` just below), so bolding the matched
            // substring on top of that would be invisible on exactly the
            // row it matters most on. Underline is a separate dimension,
            // so it stays visible whether or not the row itself is bold.
            const [before, match, after] = splitAtMatch(m.item.uuid, query);
            return (
              <Box key={`${m.folderName}/${m.typeName}/${m.item.uuid}`}>
                <Text bold={isCursor} color={isCursor ? 'cyan' : m.isActiveFolder ? 'green' : 'white'}>
                  {isCursor ? '▶ ' : '  '}
                  {m.isActiveFolder ? '● ' : '  '}
                  {/* padEnd includes +2 for the gap itself, not just the
                      column, since JSX collapses whitespace-only text
                      between expressions on separate lines to nothing, a
                      gap relying on incidental leftover padding would
                      vanish whenever content exactly fills the column. */}
                  {trunc(folderLabel(m.folderName), SEARCH_COL_FOLDER).padEnd(SEARCH_COL_FOLDER + 2)}
                  {trunc(m.typeName, SEARCH_COL_TYPE).padEnd(SEARCH_COL_TYPE + 2)}
                  {before}<Text underline>{match}</Text>{after}
                </Text>
              </Box>
            );
          })}
          {results.length > SEARCH_MAX_VISIBLE && (
            <Text color="gray">{clampedIdx + 1} of {results.length} matches</Text>
          )}
        </Box>
      )}
      <ButtonBar buttons={[
        { key: 'Enter', label: 'Jump to selected', color: 'cyan' },
        { key: '↑↓',    label: 'Select', color: 'gray' },
        { key: 'Esc',   label: 'Cancel', color: 'red' },
      ]} />
    </Dialog>
  );
}

// ── PullMoreModal ─────────────────────────────────────────────────────────────
// Adds items via a one-off query without touching the folder's stored
// tracking query — for growing a folder's contents, not redefining what `f`
// re-syncs going forward. update-inserts-from-server merges rather than
// replaces, so this is additive.

const PULL_MORE_N_FIELDS = 3; // env=0  limit=1  query=2

export function PullMoreModal({ folder, currentQuery, onConfirm, onCancel }) {
  const [fieldIdx, setField]  = useState(0);
  const [ready,    setReady]  = useState(0);
  const [envIdx,   setEnvIdx] = useState(0);
  const [limitIdx, setLimitIdx] = useState(0); // index into QUERY_LIMIT_PRESETS — 0 = All
  const [query,    setQuery]  = useState('');
  const [queued,   setQueued] = useState([]); // queries already added to this batch

  useEffect(() => { setReady(fieldIdx); }, [fieldIdx]);

  // Enter on non-empty text adds it to the batch (chip-input style, paired
  // with whatever Limit is currently selected so each query can carry its
  // own cap); Enter on an already-empty field runs everything queued so
  // far — so "type, Enter, type, Enter, ..., Enter" both builds and runs
  // the batch.
  const submitQuery = (value) => {
    const trimmed = value.trim();
    if (trimmed) {
      setQueued(prev => [...prev, { query: trimmed, limit: QUERY_LIMIT_PRESETS[limitIdx] }]);
      setQuery('');
      return;
    }
    if (queued.length > 0) onConfirm({ env: TRACKING_ENVS[envIdx], queries: queued });
  };

  useInput((input, key) => {
    if (key.escape) { onCancel(); return; }
    if (key.tab && !key.shift) { setField(f => (f + 1) % PULL_MORE_N_FIELDS); return; }
    if (key.shift && key.tab)  { setField(f => (f - 1 + PULL_MORE_N_FIELDS) % PULL_MORE_N_FIELDS); return; }
    if (fieldIdx === 0) {
      if (key.leftArrow)  { setEnvIdx(i => Math.max(0, i - 1)); return; }
      if (key.rightArrow) { setEnvIdx(i => Math.min(TRACKING_ENVS.length - 1, i + 1)); return; }
      if (key.downArrow)  { setField(1); return; }
    }
    if (fieldIdx === 1) {
      if (key.leftArrow)  { setLimitIdx(i => Math.max(0, i - 1)); return; }
      if (key.rightArrow) { setLimitIdx(i => Math.min(QUERY_LIMIT_PRESETS.length - 1, i + 1)); return; }
      if (key.downArrow)  { setField(2); return; }
    }
    if (fieldIdx === 2) {
      // TextInput's own onSubmit already handles Enter once it's mounted (ready === 2) —
      // only fall back to handling it here for the one-tick window before it mounts,
      // otherwise both fire and the query gets added twice.
      if (key.return && ready !== 2) { submitQuery(query); return; }
      if (key.backspace && !query) { setQueued(prev => prev.slice(0, -1)); return; } // remove last queued
    }
  });

  const fc = fi => fieldIdx === fi ? 'cyan' : 'gray';
  const enterLabel = query.trim() ? 'Add query' : (queued.length > 0 ? `Run ${queued.length}` : 'Add query');

  return (
    <Dialog title={`⊕  Pull more into '${folderLabel(folder.name)}'`} titleColor="cyan" width={88}>
      <Text color="gray">Adds matching items on top of what's already here — doesn't</Text>
      <Text color="gray">change the folder's tracked query, and existing items are kept.</Text>
      {currentQuery?.query && (
        <Text color="gray">Currently tracks: <Text color="white">{currentQuery.env} {trunc(currentQuery.query, 44)}</Text></Text>
      )}
      <Box height={1} />

      {/* Env slider */}
      <Box>
        <Text color={fc(0)}>{'Env    '}</Text>
        <Box gap={2}>
          {TRACKING_ENVS.map((e, i) => {
            const sel = i === envIdx;
            const foc = fieldIdx === 0;
            return (
              <Text key={e} bold={sel} color={sel && foc ? 'cyan' : sel ? 'white' : 'gray'}>
                {foc && sel ? `[ ${e} ]` : e}
              </Text>
            );
          })}
        </Box>
      </Box>

      {/* Limit slider */}
      <Box marginTop={1}>
        <Text color={fc(1)}>{'Limit  '}</Text>
        <Box gap={2}>
          {QUERY_LIMIT_PRESETS.map((lim, i) => {
            const sel = i === limitIdx;
            const foc = fieldIdx === 1;
            const label = formatQueryLimit(lim);
            return (
              <Text key={label} bold={sel} color={sel && foc ? 'cyan' : sel ? 'white' : 'gray'}>
                {foc && sel ? `[ ${label} ]` : label}
              </Text>
            );
          })}
        </Box>
      </Box>
      <Text color="gray">Applies to the next query you add — each queued query keeps its own limit.</Text>

      {/* Queries queued so far */}
      {queued.length > 0 && (
        <Box flexDirection="column" marginTop={1}>
          <Text color="gray">Queued to run in order:</Text>
          {queued.map((q, i) => (
            <Box key={i} paddingLeft={2}>
              <Text color="white">{i + 1}. {trunc(q.query, 54)}</Text>
              <Text color="gray">  (limit: {formatQueryLimit(q.limit)})</Text>
            </Box>
          ))}
        </Box>
      )}

      {/* Query input */}
      <Box marginTop={1}>
        <Text color={fc(2)}>{'Query  '}</Text>
        {ready === 2
          ? <TextInput value={query} onChange={setQuery} placeholder="?type=FileSet&status=open" onSubmit={submitQuery} />
          : <Text color={query ? 'white' : 'gray'}>{query || '?type=FileSet&status=open'}</Text>}
      </Box>

      <ButtonBar buttons={[
        { key: 'Enter',     label: enterLabel,      color: 'green' },
        { key: 'Backspace', label: 'Remove last',   color: 'yellow' },
        { key: 'Tab',       label: 'Next field',    color: 'cyan' },
        { key: 'Esc',       label: 'Cancel',        color: 'red' },
      ]} />
    </Dialog>
  );
}

// ── AnonymizeModal ────────────────────────────────────────────────────────────

export function AnonymizeModal({ folder, onConfirm, onCancel }) {
  const N_FIELDS = 2; // name=0  seed=1
  const [fieldIdx, setField] = useState(0);
  const [ready,    setReady] = useState(0); // lags fieldIdx by one tick — prevents mount race
  const [name,     setName]  = useState(`${folderLabel(folder.name)}-anon`);
  const [seed,     setSeed]  = useState('');

  useEffect(() => { setReady(fieldIdx); }, [fieldIdx]);

  const submit = () => onConfirm({ name: name.trim(), seed: seed.trim() || null });

  useInput((input, key) => {
    if (key.escape) { onCancel(); return; }
    if (key.tab && !key.shift) { setField(f => (f + 1) % N_FIELDS); return; }
    if (key.shift && key.tab)  { setField(f => (f - 1 + N_FIELDS) % N_FIELDS); return; }
  });

  const fc = fi => fieldIdx === fi ? 'cyan' : 'gray';

  return (
    <Dialog title={`⛭  Export de-identified copy — '${folderLabel(folder.name)}'`} titleColor="cyan" width={76}>
      <Text color="gray">Writes a copy to ~/smaht-im-exports/ — the working copy and</Text>
      <Text color="gray">every other folder are untouched. UUIDs are remapped, identifying</Text>
      <Text color="gray">fields scrubbed, and quasi-identifiers shuffled across records.</Text>
      <Text color="yellow">Review the output and _ANONYMIZATION_REPORT.json before sharing.</Text>
      <Box height={1} />

      <Box>
        <Text color={fc(0)}>{'Export name  '}</Text>
        {ready === 0
          ? <TextInput value={name} onChange={setName} onSubmit={submit} />
          : <Text color="white">{name}</Text>}
      </Box>

      <Box marginTop={1}>
        <Text color={fc(1)}>{'Seed (opt.)  '}</Text>
        {ready === 1
          ? <TextInput
              value={seed}
              onChange={setSeed}
              placeholder="blank = random, not reproducible"
              onSubmit={submit}
            />
          : <Text color={seed ? 'white' : 'gray'}>{seed || 'blank = random, not reproducible'}</Text>}
      </Box>

      <ButtonBar buttons={[
        { key: 'Enter', label: 'Export',     color: 'green' },
        { key: 'Tab',   label: 'Next field', color: 'cyan'  },
        { key: 'Esc',   label: 'Cancel',     color: 'red'   },
      ]} />
    </Dialog>
  );
}

// ── NotificationBar ───────────────────────────────────────────────────────────

export function NotificationBar({ message, isError }) {
  if (!message) return null;
  return (
    <Box paddingX={2} paddingY={0}>
      <Text color={isError ? 'red' : 'green'}>{isError ? '✗ ' : '✓ '}{message}</Text>
    </Box>
  );
}
