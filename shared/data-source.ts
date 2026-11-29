// Where an API answer's data came from (SPEC-DETAILED failure table, PLAN 6.1d
// and 6.1e). The API sends the header only when PostgreSQL could not answer:
//   memory  the in-memory copy loaded earlier (PostgreSQL down, API already running)
//   none    no copy at all (PostgreSQL down when the API started)

export const DATA_SOURCE_HEADER = 'x-data-source';
export type DataSource = 'db' | 'memory' | 'none';

/** "PostgreSQL down, API already running". */
export const OUT_OF_DATE_MESSAGE = 'Some information may be out of date';
/** "PostgreSQL down when the API starts". */
export const LIMITED_MESSAGE = 'Search is limited to addresses and map pins. Fares unavailable';
