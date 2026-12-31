import { hash } from '../temporary-idle/environment-cfn.mjs'
import { requireState } from './permanent-cli.mjs'

const family = /^arn:aws:ecs:([a-z0-9-]+):([0-9]{12}):task-definition\/[A-Za-z0-9_-]{1,255}:[1-9][0-9]*$/
const name = 'platform_legacy_web_opening_fence'

export function legacyWebOpeningSource(release) {
  const vars = release?.definition?.ContainerDefinitions?.find(row => row.Name === 'web')?.Environment ?? []
  if (!vars.some(row => row.Name === 'TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED' && row.Value === 'true') ||
      vars.some(row => row.Name === 'TECHLONG_FIRST_OPEN_ECS_TASK_PROTECTION' && row.Value === 'required-v1')) return null
  const { taskDefinitionArn, serviceArn } = release
  const match = family.exec(taskDefinitionArn ?? '')
  requireState(match && serviceArn?.startsWith(`arn:aws:ecs:${match[1]}:${match[2]}:service/`), 'LEGACY_OPENING_FENCE_SCOPE')
  const body = `BEGIN
  IF OLD.dispatch_started_at IS NULL AND NEW.dispatch_started_at IS NOT NULL
    AND NEW.dispatch_kind = 'web_child'
    AND NEW.dispatch_host_task_definition_arn = '${taskDefinitionArn}' THEN
    RAISE EXCEPTION 'Legacy Web opening dispatch is fenced for rollout' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END`
  return { serviceArn, taskDefinitionArn, sha256: hash({ name, body, event: 'BEFORE UPDATE OF dispatch_started_at' }), body }
}

export async function readLegacyWebOpeningFence(client, source) {
  const { rows } = await client.query(`SELECT p.prosrc AS body, (t.tgenabled = 'A' AND t.tgtype = 19
      AND t.tgattr::text = a.attnum::text AND t.tgqual IS NULL AND t.tgnargs = 0
      AND NOT p.prosecdef AND p.proconfig = ARRAY['search_path=pg_catalog, pg_temp']) AS valid
    FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    JOIN pg_catalog.pg_attribute a ON a.attrelid = t.tgrelid AND a.attname = 'dispatch_started_at'
    WHERE t.tgrelid = 'public.first_open_executions'::regclass AND t.tgname = '${name}'
      AND NOT t.tgisinternal AND n.nspname = 'public' AND p.proname = '${name}'`)
  requireState(rows.length === 0 || rows.length === 1 && rows[0].valid === true && rows[0].body === source.body,
    'LEGACY_OPENING_FENCE_CATALOG_CHANGED')
  const live = await client.query(`SELECT NOT EXISTS (
    SELECT 1 FROM public.first_open_executions WHERE dispatch_kind = 'web_child' AND dispatch_started_at IS NOT NULL
      AND (dispatch_host_task_definition_arn = $1 OR dispatch_host_task_definition_arn IS NULL)
      AND dispatch_child_exit_at IS NULL AND dispatch_outcome IS DISTINCT FROM 'failed'
    ) AS "legacyOpeningIdle"`, [source.taskDefinitionArn])
  requireState(live.rows.length === 1 && typeof live.rows[0].legacyOpeningIdle === 'boolean', 'LEGACY_OPENING_FENCE_READBACK')
  return { installed: rows.length === 1, idle: live.rows[0].legacyOpeningIdle }
}

export async function installLegacyWebOpeningFence(client, source) {
  // Serialize the absence check with the exact UPDATE used to claim a launch.
  await client.query('LOCK TABLE public.first_open_executions IN SHARE ROW EXCLUSIVE MODE NOWAIT')
  const observed = await readLegacyWebOpeningFence(client, source)
  requireState(observed.idle, 'WEB_OPENING_IN_PROGRESS')
  if (observed.installed) return
  await client.query(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql
    SET search_path TO pg_catalog, pg_temp AS $fence$${source.body}$fence$`)
  await client.query(`CREATE TRIGGER ${name} BEFORE UPDATE OF dispatch_started_at ON public.first_open_executions
    FOR EACH ROW EXECUTE FUNCTION public.${name}()`)
  await client.query(`ALTER TABLE public.first_open_executions ENABLE ALWAYS TRIGGER ${name}`)
}

export function verifyLegacyWebOpeningFence(release, proof) {
  const source = legacyWebOpeningSource(release)
  requireState(source && proof?.idle === true && proof?.installed === true && proof.sha256 === source.sha256 &&
    proof.taskDefinitionArn === source.taskDefinitionArn && proof.serviceArn === source.serviceArn,
    'WEB_OPENING_TASK_PROTECTION_REQUIRED')
}
