import { ERP_PERSONAL_USER } from '@cvs/db';

/** The service account is an operational connection, outside personnel reporting. */
export const staffAccountSql = (u = 'u'): string => `${u}.id <> '${ERP_PERSONAL_USER}'`;

/** A real user is a staff account outside the system and excluded-team categories. */
export const realUserSql = (u = 'u', t = 't'): string => `(${staffAccountSql(u)} and not ${u}.system and not coalesce(${t}.excluded_from_reports, false))`;
