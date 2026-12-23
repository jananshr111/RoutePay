const fs = require('fs/promises');
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');
const { parse: parseCsv } = require('csv-parse');
const ExcelJS = require('exceljs');
const station = require('./stationIntegrationService');
const onRoad = require('./onRoadIntegrationService');
const { text, integer, timestamp } = require('../utils/validation');

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_DATA_ROWS = 5000;
const MAX_COLUMNS = 50;
const MAX_REPORTED_ERRORS = 1000;
const ID_MAX = 200;
const REASON_MAX = 1000;

// Decompression-bomb limits for .xlsx (a ZIP archive). A legitimate 5000-row
// sheet inflates to a few MB; these bounds leave ample headroom.
const ZIP_MAX_ENTRIES = 1000;
const ZIP_MAX_ENTRY_BYTES = 25 * 1024 * 1024;
const ZIP_MAX_TOTAL_BYTES = 50 * 1024 * 1024;

const inflateRaw = promisify(zlib.inflateRaw);

const NUMERIC_COLUMNS = new Set(['assignedcount']);

const KINDS = {
  STATION: {
    required: ['shipmentId', 'routeId', 'cycleId', 'inductedAt', 'sourceEventId'],
    optional: [],
  },
  ASSIGNMENTS: {
    required: ['driverId', 'routeId', 'cycleId', 'assignmentId', 'assignedShipmentIds', 'assignedAt', 'sourceEventId'],
    optional: ['type'],
  },
  RETURNS: {
    required: ['driverId', 'cycleId', 'assignmentId', 'assignedCount', 'returnedAt', 'sourceEventId', 'shipmentId', 'outcome'],
    optional: ['reason'],
  },
};

class ImportValidationError extends Error {
  constructor(message, errors) {
    super(message);
    this.status = 422;
    this.errorCount = errors.length;
    this.errors = errors.slice(0, MAX_REPORTED_ERRORS);
  }
}

function reject(message, errors = []) {
  throw new ImportValidationError(message, errors);
}

async function loadBuffer(source) {
  if (Buffer.isBuffer(source)) {
    if (source.length > MAX_FILE_BYTES) reject('File exceeds the 5 MB limit');
    return source;
  }
  if (typeof source === 'string' && source) {
    const stat = await fs.stat(source);
    if (!stat.isFile()) reject('Import source is not a file');
    if (stat.size > MAX_FILE_BYTES) reject('File exceeds the 5 MB limit');
    return fs.readFile(source);
  }
  throw new TypeError('Import source must be a Buffer or a file path');
}

function fileExtension(originalName) {
  const ext = path.extname(String(originalName || '')).toLowerCase();
  if (ext !== '.csv' && ext !== '.xlsx') reject('Only .csv and .xlsx files are accepted');
  return ext;
}

// ---------- CSV ----------

function decodeUtf8(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return reject('CSV file must be UTF-8 encoded');
  }
}

function parseCsvRecords(content) {
  return new Promise((resolve, reject_) => {
    parseCsv(
      content,
      {
        bom: true,
        trim: true,
        skip_empty_lines: true,
        relax_column_count: false,
        max_record_size: 64 * 1024,
        info: true,
        // Header + cap + 1 so an oversize file is detected without parsing all of it.
        to: MAX_DATA_ROWS + 2,
      },
      (err, records) => (err ? reject_(err) : resolve(records)),
    );
  });
}

async function readCsv(buffer) {
  let records;
  try {
    records = await parseCsvRecords(decodeUtf8(buffer));
  } catch (err) {
    if (err instanceof ImportValidationError) throw err;
    return reject(`CSV could not be parsed: ${err.message}`);
  }
  if (!records.length) reject('File is empty; a header row is required');
  const [header, ...data] = records;
  return {
    headerCells: header.record,
    rows: data.map(({ record, info }) => ({ rowNumber: info.lines, cells: record })),
  };
}

// ---------- XLSX ----------

// Walks the ZIP central directory and actually inflates every entry with a
// hard output cap, so a lying size header cannot cause unbounded expansion
// when ExcelJS (via JSZip, which has no limits) later reads the archive.
async function assertSafeZip(buffer) {
  if (buffer.length < 22 || buffer.readUInt32LE(0) !== 0x04034b50) reject('File is not a valid .xlsx workbook');

  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 0xffff); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) reject('File is not a valid .xlsx workbook');

  const entries = buffer.readUInt16LE(eocd + 10);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (entries === 0xffff || cdOffset === 0xffffffff) reject('ZIP64 workbooks are not supported');
  if (entries === 0 || entries > ZIP_MAX_ENTRIES) reject('Workbook has an unexpected number of parts');

  let offset = cdOffset;
  let total = 0;
  for (let n = 0; n < entries; n++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) reject('Workbook ZIP directory is corrupt');
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const declaredSize = buffer.readUInt32LE(offset + 24);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    offset += 46 + nameLen + extraLen + commentLen;

    if (flags & 0x1) reject('Encrypted workbooks are not supported');
    if (declaredSize > ZIP_MAX_ENTRY_BYTES) reject('Workbook part exceeds the decompressed size limit');
    total += declaredSize;
    if (total > ZIP_MAX_TOTAL_BYTES) reject('Workbook exceeds the decompressed size limit');

    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) reject('Workbook ZIP entry is corrupt');
    const dataStart = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28);
    if (dataStart + compressedSize > buffer.length) reject('Workbook ZIP entry is truncated');
    const data = buffer.subarray(dataStart, dataStart + compressedSize);

    let actualSize;
    if (method === 0) {
      actualSize = data.length;
    } else if (method === 8) {
      try {
        actualSize = (await inflateRaw(data, { maxOutputLength: declaredSize + 1 })).length;
      } catch {
        reject('Workbook part is corrupt or exceeds its declared size');
      }
    } else {
      reject('Workbook uses an unsupported compression method');
    }
    if (actualSize !== declaredSize) reject('Workbook part does not match its declared size');
  }
}

function cellToString(value, rowNumber, column, errors) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'number') {
    // Numeric cells silently drop leading zeros and lose precision on long
    // IDs, so only count columns may be numeric; everything else must be text.
    if (!NUMERIC_COLUMNS.has(String(column).toLowerCase())) {
      errors.push({ row: rowNumber, field: column, message: 'Numeric cells are not accepted here; format the column as Text so IDs keep leading zeros' });
      return '';
    }
    if (!Number.isSafeInteger(value)) {
      errors.push({ row: rowNumber, field: column, message: 'Must be a whole number' });
      return '';
    }
    return String(value);
  }
  if (value instanceof Date) {
    errors.push({ row: rowNumber, field: column, message: 'Excel date cells are not accepted; enter timestamps as ISO 8601 text with an explicit timezone (e.g. 2026-11-28T09:00:00+02:00)' });
    return '';
  }
  if (typeof value === 'object') {
    if (Array.isArray(value.richText)) return value.richText.map((r) => r.text).join('').trim();
    if ('formula' in value || 'sharedFormula' in value) {
      errors.push({ row: rowNumber, field: column, message: 'Formulas are not accepted; paste values only' });
      return '';
    }
    if ('error' in value) {
      errors.push({ row: rowNumber, field: column, message: `Cell contains an error value (${value.error})` });
      return '';
    }
    if (typeof value.text === 'string') return value.text.trim();
  }
  errors.push({ row: rowNumber, field: column, message: 'Unsupported cell type' });
  return '';
}

async function readXlsx(buffer) {
  await assertSafeZip(buffer);
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer);
  } catch (err) {
    reject(`Workbook could not be read: ${err.message}`);
  }
  const sheet = workbook.worksheets[0];
  if (!sheet) reject('Workbook has no worksheets');
  if (sheet.actualRowCount > MAX_DATA_ROWS + 1) reject(`File exceeds the ${MAX_DATA_ROWS} data row limit`);
  if (sheet.actualColumnCount > MAX_COLUMNS) reject(`File exceeds the ${MAX_COLUMNS} column limit`);

  const cellErrors = [];
  const headerRow = sheet.getRow(1);
  const headerCells = [];
  for (let c = 1; c <= headerRow.cellCount; c++) headerCells.push(cellToString(headerRow.getCell(c).value, 1, `column ${c}`, cellErrors));
  while (headerCells.length && headerCells[headerCells.length - 1] === '') headerCells.pop();

  const rows = [];
  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;
    const cells = [];
    for (let c = 1; c <= Math.max(row.cellCount, headerCells.length); c++) {
      const column = headerCells[c - 1] || `column ${c}`;
      const value = cellToString(row.getCell(c).value, rowNumber, column, cellErrors);
      if (c > headerCells.length) {
        if (value !== '') cellErrors.push({ row: rowNumber, field: column, message: 'Value outside the header columns' });
      } else {
        cells.push(value);
      }
    }
    rows.push({ rowNumber, cells });
  });
  return { headerCells, rows, cellErrors };
}

// ---------- Shared parsing ----------

function mapHeaders(headerCells, kind) {
  const { required, optional } = KINDS[kind];
  const canonical = new Map([...required, ...optional].map((h) => [h.toLowerCase(), h]));
  const errors = [];
  const seen = new Map();
  const columns = headerCells.map((raw, i) => {
    const name = String(raw).trim();
    if (!name) {
      errors.push({ row: 1, field: `column ${i + 1}`, message: 'Header cell is empty' });
      return null;
    }
    const key = name.toLowerCase();
    if (seen.has(key)) errors.push({ row: 1, field: name, message: `Duplicate header (also column ${seen.get(key) + 1})` });
    else seen.set(key, i);
    if (!canonical.has(key)) {
      errors.push({ row: 1, field: name, message: 'Unknown header' });
      return null;
    }
    return canonical.get(key);
  });
  for (const h of required) if (!seen.has(h.toLowerCase())) errors.push({ row: 1, field: h, message: 'Required header is missing' });
  if (errors.length) reject('File headers are invalid', errors);
  return columns;
}

async function readRows(source, originalName, kind) {
  const ext = fileExtension(originalName);
  const buffer = await loadBuffer(source);
  const { headerCells, rows, cellErrors = [] } = ext === '.csv' ? await readCsv(buffer) : await readXlsx(buffer);
  if (!headerCells.length) reject('File is empty; a header row is required');
  const columns = mapHeaders(headerCells, kind);

  let blankRowsIgnored = 0;
  const dataRows = [];
  for (const { rowNumber, cells } of rows) {
    if (cells.every((c) => c === '')) { blankRowsIgnored++; continue; }
    const values = {};
    columns.forEach((name, i) => { if (name) values[name] = cells[i] ?? ''; });
    dataRows.push({ rowNumber, values });
  }
  if (dataRows.length > MAX_DATA_ROWS) reject(`File exceeds the ${MAX_DATA_ROWS} data row limit`);
  if (!dataRows.length) reject('File contains no data rows');
  return { dataRows, blankRowsIgnored, cellErrors };
}

// Runs a shared validator and records its message against the row instead of
// aborting, so one response lists every problem in the file.
function field(errors, rowNumber, name, fn) {
  try {
    return fn();
  } catch (err) {
    if (err && err.status === 400) {
      errors.push({ row: rowNumber, field: name, message: err.message });
      return undefined;
    }
    throw err;
  }
}

function required(errors, row, name, max = ID_MAX) {
  return field(errors, row.rowNumber, name, () => text(row.values[name], name, max));
}

function iso(errors, row, name) {
  const value = required(errors, row, name);
  if (value !== undefined) field(errors, row.rowNumber, name, () => timestamp(value, name));
  return value;
}

function trackSourceEvent(errors, seen, rowNumber, sourceEventId) {
  if (sourceEventId === undefined) return;
  if (seen.has(sourceEventId)) {
    errors.push({ row: rowNumber, field: 'sourceEventId', message: `Duplicate sourceEventId in file (first used on row ${seen.get(sourceEventId)})` });
  } else {
    seen.set(sourceEventId, rowNumber);
  }
}

function buildStationEvents(dataRows, errors) {
  const seen = new Map();
  return dataRows.map((row) => {
    const event = {
      shipmentId: required(errors, row, 'shipmentId'),
      routeId: required(errors, row, 'routeId'),
      cycleId: required(errors, row, 'cycleId'),
      inductedAt: iso(errors, row, 'inductedAt'),
      sourceEventId: required(errors, row, 'sourceEventId'),
    };
    trackSourceEvent(errors, seen, row.rowNumber, event.sourceEventId);
    return { rows: [row.rowNumber], event };
  });
}

function buildAssignmentEvents(dataRows, errors) {
  const seen = new Map();
  return dataRows.map((row) => {
    const rawIds = required(errors, row, 'assignedShipmentIds', 5000 * (ID_MAX + 1));
    let assignedShipmentIds;
    if (rawIds !== undefined) {
      assignedShipmentIds = rawIds.split(';').map((s) => s.trim());
      if (assignedShipmentIds.some((s) => !s)) errors.push({ row: row.rowNumber, field: 'assignedShipmentIds', message: 'Shipment IDs must be separated by single semicolons with no empty entries' });
      else if (new Set(assignedShipmentIds).size !== assignedShipmentIds.length) errors.push({ row: row.rowNumber, field: 'assignedShipmentIds', message: 'Duplicate shipment IDs in assignment' });
    }

    // A blank or absent type means REGULAR; anything else must be REGULAR or RESCUE.
    const rawType = (row.values.type || '').trim().toUpperCase();
    const type = rawType || 'REGULAR';
    if (!['REGULAR', 'RESCUE'].includes(type)) errors.push({ row: row.rowNumber, field: 'type', message: 'type must be REGULAR or RESCUE (blank defaults to REGULAR)' });

    const event = {
      driverId: required(errors, row, 'driverId'),
      routeId: required(errors, row, 'routeId'),
      cycleId: required(errors, row, 'cycleId'),
      assignmentId: required(errors, row, 'assignmentId'),
      assignedShipmentIds,
      assignedAt: iso(errors, row, 'assignedAt'),
      type,
      sourceEventId: required(errors, row, 'sourceEventId'),
    };
    trackSourceEvent(errors, seen, row.rowNumber, event.sourceEventId);
    return { rows: [row.rowNumber], event };
  });
}

const OUTCOMES = ['DELIVERED', 'RETURNED', 'UNRESOLVED'];

// One row per shipment; rows are grouped into one return event per
// (cycleId, assignmentId, sourceEventId). driverId, assignedCount and
// returnedAt must be identical across a group, and the group must contain
// exactly assignedCount shipments.
function buildReturnEvents(dataRows, errors) {
  const groups = new Map();
  const sourceOwner = new Map();

  for (const row of dataRows) {
    const cycleId = required(errors, row, 'cycleId');
    const assignmentId = required(errors, row, 'assignmentId');
    const sourceEventId = required(errors, row, 'sourceEventId');
    const driverId = required(errors, row, 'driverId');
    const returnedAt = iso(errors, row, 'returnedAt');
    const shipmentId = required(errors, row, 'shipmentId');
    const rawCount = required(errors, row, 'assignedCount');
    let assignedCount;
    if (rawCount !== undefined) {
      if (!/^\d+$/.test(rawCount)) errors.push({ row: row.rowNumber, field: 'assignedCount', message: 'assignedCount must be a whole number' });
      else assignedCount = field(errors, row.rowNumber, 'assignedCount', () => integer(Number(rawCount), 'assignedCount', 1, MAX_DATA_ROWS));
    }
    const rawOutcome = required(errors, row, 'outcome');
    const outcome = rawOutcome && rawOutcome.toUpperCase();
    if (outcome && !OUTCOMES.includes(outcome)) errors.push({ row: row.rowNumber, field: 'outcome', message: `outcome must be one of ${OUTCOMES.join(', ')}` });
    const rawReason = row.values.reason || '';
    const reason = rawReason ? field(errors, row.rowNumber, 'reason', () => text(rawReason, 'reason', REASON_MAX)) : null;
    if (outcome && outcome !== 'DELIVERED' && !rawReason) errors.push({ row: row.rowNumber, field: 'reason', message: 'reason is required for RETURNED and UNRESOLVED shipments' });

    if (cycleId === undefined || assignmentId === undefined || sourceEventId === undefined) continue;

    const key = JSON.stringify([cycleId, assignmentId, sourceEventId]);
    if (sourceOwner.has(sourceEventId) && sourceOwner.get(sourceEventId).key !== key) {
      errors.push({ row: row.rowNumber, field: 'sourceEventId', message: `sourceEventId already used for a different assignment on row ${sourceOwner.get(sourceEventId).row}` });
      continue;
    }
    if (!sourceOwner.has(sourceEventId)) sourceOwner.set(sourceEventId, { key, row: row.rowNumber });

    let group = groups.get(key);
    if (!group) {
      group = { rows: [], shipments: new Map(), event: { driverId, cycleId, assignmentId, assignedCount, returnedAt, sourceEventId, results: [] } };
      groups.set(key, group);
    } else {
      for (const [name, value] of [['driverId', driverId], ['assignedCount', assignedCount], ['returnedAt', returnedAt]]) {
        if (value !== undefined && group.event[name] !== undefined && group.event[name] !== value) {
          errors.push({ row: row.rowNumber, field: name, message: `${name} differs from row ${group.rows[0]} of the same return event` });
        }
      }
    }
    group.rows.push(row.rowNumber);
    if (shipmentId !== undefined) {
      if (group.shipments.has(shipmentId)) {
        errors.push({ row: row.rowNumber, field: 'shipmentId', message: `Shipment already listed on row ${group.shipments.get(shipmentId)} of this return event` });
      } else {
        group.shipments.set(shipmentId, row.rowNumber);
      }
    }
    group.event.results.push({ shipmentId, outcome, reason });
  }

  for (const group of groups.values()) {
    const { assignedCount } = group.event;
    if (assignedCount !== undefined && group.rows.length !== assignedCount) {
      errors.push({ row: group.rows[0], field: 'assignedCount', message: `Return event ${group.event.sourceEventId} has ${group.rows.length} shipment rows but assignedCount is ${assignedCount}; every assigned shipment must have exactly one row` });
    }
  }
  return [...groups.values()].map(({ rows, event }) => ({ rows, event }));
}

const BUILDERS = { STATION: buildStationEvents, ASSIGNMENTS: buildAssignmentEvents, RETURNS: buildReturnEvents };
const INGEST = {
  STATION: (event, actorId) => station.ingestInductEvent(event, actorId),
  ASSIGNMENTS: (event, actorId) => onRoad.ingestAssignmentEvent(event, actorId),
  RETURNS: (event, actorId) => onRoad.ingestReturnEvent(event, actorId),
};

// Validates the whole file first; nothing is applied if any row is invalid.
// Valid events are then ingested one at a time, each in its own service
// transaction, and every event's outcome is reported.
async function runImport(kind, source, originalName, actorId) {
  const { dataRows, blankRowsIgnored, cellErrors } = await readRows(source, originalName, kind);
  const errors = [...cellErrors];
  const units = BUILDERS[kind](dataRows, errors);
  if (errors.length) {
    errors.sort((a, b) => a.row - b.row);
    reject(`File has ${errors.length} validation error(s); nothing was imported`, errors);
  }

  const report = {
    kind,
    fileName: path.basename(String(originalName)),
    totalRows: dataRows.length,
    blankRowsIgnored,
    events: units.length,
    created: 0,
    duplicates: 0,
    rejected: 0,
    failed: 0,
    items: [],
  };

  for (const { rows, event } of units) {
    const item = { rows, sourceEventId: event.sourceEventId };
    try {
      const outcome = await INGEST[kind](event, actorId);
      if (outcome && outcome.rejected) {
        report.rejected++;
        Object.assign(item, { status: 'REJECTED', error: outcome.policyException });
      } else if (outcome && outcome.duplicate) {
        report.duplicates++;
        item.status = 'DUPLICATE';
      } else {
        report.created++;
        item.status = 'CREATED';
      }
    } catch (err) {
      report.failed++;
      if (err && err.status) {
        Object.assign(item, { status: 'FAILED', httpStatus: err.status, error: err.message });
      } else {
        console.error(`Import ${kind} event ${event.sourceEventId} failed`, err);
        Object.assign(item, { status: 'FAILED', httpStatus: 500, error: 'Internal error while processing this event' });
      }
    }
    report.items.push(item);
  }
  return report;
}

function importStation(source, originalName, actorId) {
  return runImport('STATION', source, originalName, actorId);
}

function importAssignments(source, originalName, actorId) {
  return runImport('ASSIGNMENTS', source, originalName, actorId);
}

// actorId is required: payroll calculation triggered by a return is audited.
function importReturns(source, originalName, actorId) {
  if (typeof actorId !== 'string' || !actorId) throw new TypeError('importReturns requires the acting user id');
  return runImport('RETURNS', source, originalName, actorId);
}

module.exports = {
  KINDS,
  MAX_DATA_ROWS,
  MAX_FILE_BYTES,
  ImportValidationError,
  importStation,
  importAssignments,
  importReturns,
};
