import { readAccountSettingsVersionChangeV1 } from '@happier-dev/protocol/changes';

const broadCursorKey = 'accountChangedAtCursor';
const previousHint = '"AccountChange"."hint"';
const previousCursor = '"AccountChange"."cursor"';
const incomingHint = 'EXCLUDED."hint"';

function asHintRecord(hint: unknown): Readonly<Record<string, unknown>> | undefined {
    return hint !== null && typeof hint === 'object' && !Array.isArray(hint)
        ? hint as Record<string, unknown> : undefined;
}

/** Portable equivalent of the native upsert folds, used under the Account writer lock. */
export function coalesceAccountSelfSettingsHint(
    previous: Readonly<{ cursor: number; hint: unknown }> | null,
    settingsVersion: number,
) {
    if (!previous || readAccountSettingsVersionChangeV1({ kind: 'account', entityId: 'self', hint: previous.hint }) !== null) {
        return { settingsVersion };
    }
    const retained = asHintRecord(previous.hint);
    return { settingsVersion, [broadCursorKey]: retained?.[broadCursorKey] ?? previous.cursor };
}

/** Fold a known settings-only write against the row replaced by the upsert. */
export function coalesceAccountSelfSettingsHintSql(dialect: 'postgres' | 'sqlite'): string {
    if (dialect === 'postgres') {
        return `CASE
            WHEN (
                ${previousHint} = jsonb_build_object('settingsVersion', ${previousHint}->'settingsVersion')
                AND CASE WHEN jsonb_typeof(${previousHint}->'settingsVersion') = 'number' THEN
                    (${previousHint}->>'settingsVersion')::numeric BETWEEN 0 AND 9007199254740991
                    AND mod((${previousHint}->>'settingsVersion')::numeric, 1) = 0
                ELSE FALSE END
            ) THEN ${incomingHint}
            ELSE ${incomingHint} || jsonb_build_object('${broadCursorKey}',
                    COALESCE(${previousHint}->'${broadCursorKey}', to_jsonb(${previousCursor})))
        END`;
    }
    const settingsVersion = `json_extract(${previousHint}, '$.settingsVersion')`;
    const broadCursor = `json_extract(${previousHint}, '$.${broadCursorKey}')`;
    return `CASE
        WHEN json(${previousHint}) = json_object('settingsVersion', ${settingsVersion})
            AND json_type(${previousHint}, '$.settingsVersion') IN ('integer', 'real')
            AND ${settingsVersion} BETWEEN 0 AND 9007199254740991
            AND ${settingsVersion} = CAST(${settingsVersion} AS INTEGER)
        THEN ${incomingHint}
        ELSE json_set(${incomingHint},
            '$.${broadCursorKey}', COALESCE(${broadCursor}, ${previousCursor}))
    END`;
}

export function projectAccountSelfChangeHint(hint: unknown, after: number): unknown {
    const stored = asHintRecord(hint);
    if (!stored || !(broadCursorKey in stored)) return hint;
    const { [broadCursorKey]: broadCursor, settingsVersion } = stored;
    if (typeof broadCursor === 'number' && after >= broadCursor) return { settingsVersion };

    // The released daemon still reads the version from a mixed self hint.
    // The App treats it as broad when there is any other field.
    return { accountChanged: true, settingsVersion };
}
