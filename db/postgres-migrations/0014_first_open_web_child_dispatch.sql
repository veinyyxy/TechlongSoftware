-- Web hosts can carry multiple approvals. Their task ARN is diagnostic and is not unique per execution.
-- Earlier ECS dispatches retain their original task ARN, revision and meaning.
ALTER TABLE first_open_executions
  ADD COLUMN dispatch_kind text,
  ADD COLUMN dispatch_host_task_arn text,
  ADD COLUMN dispatch_host_task_definition_arn text,
  ADD COLUMN dispatch_child_pid integer,
  ADD COLUMN dispatch_child_token_sha256 text,
  ADD COLUMN dispatch_child_exit_at bigint,
  ADD COLUMN dispatch_child_exit_code integer,
  ADD COLUMN dispatch_child_exit_signal text,
  DROP CONSTRAINT first_open_executions_dispatch_check,
  ADD CONSTRAINT first_open_executions_dispatch_check CHECK ((
    dispatch_kind IS NOT DISTINCT FROM 'web_child'
    OR (dispatch_started_at IS NULL AND dispatch_token IS NULL AND dispatch_outcome IS NULL AND dispatch_task_arn IS NULL)
    OR (dispatch_started_at >= approved_at AND dispatch_token = id AND (
      (dispatch_outcome IS NULL AND dispatch_task_arn IS NULL)
      OR (dispatch_outcome IN ('failed', 'unknown') AND dispatch_task_arn IS NULL)
      OR (dispatch_outcome = 'acknowledged'
        AND dispatch_task_arn ~ '^arn:aws:ecs:[a-z0-9-]+:[0-9]{12}:task/[A-Za-z0-9_-]{1,255}/[0-9a-f]{32}$')
    ))
  ) IS TRUE),
  ADD CONSTRAINT first_open_executions_child_dispatch_check CHECK ((
    (dispatch_kind IS NULL AND dispatch_host_task_arn IS NULL AND dispatch_host_task_definition_arn IS NULL
      AND dispatch_child_pid IS NULL AND dispatch_child_token_sha256 IS NULL AND dispatch_child_exit_at IS NULL
      AND dispatch_child_exit_code IS NULL AND dispatch_child_exit_signal IS NULL)
    OR (dispatch_kind = 'web_child' AND dispatch_task_arn IS NULL AND dispatch_task_definition_arn IS NULL AND (
      (dispatch_started_at IS NULL AND dispatch_token IS NULL AND dispatch_outcome IS NULL
        AND dispatch_host_task_arn IS NULL AND dispatch_host_task_definition_arn IS NULL)
      OR (dispatch_started_at >= approved_at AND dispatch_token = id
        AND dispatch_host_task_arn ~ '^arn:aws:ecs:[a-z0-9-]+:[0-9]{12}:task/[A-Za-z0-9_-]{1,255}/[0-9a-f]{32}$'
        AND dispatch_host_task_definition_arn ~ '^arn:aws:ecs:[a-z0-9-]+:[0-9]{12}:task-definition/[A-Za-z0-9_-]{1,255}:[1-9][0-9]*$'
        AND split_part(dispatch_host_task_definition_arn, ':', 4) = split_part(dispatch_host_task_arn, ':', 4)
        AND split_part(dispatch_host_task_definition_arn, ':', 5) = split_part(dispatch_host_task_arn, ':', 5))
    ) AND (
      ((dispatch_outcome IS NULL OR dispatch_outcome IN ('failed', 'unknown'))
        AND dispatch_child_pid IS NULL AND dispatch_child_token_sha256 IS NULL AND dispatch_child_exit_at IS NULL
        AND dispatch_child_exit_code IS NULL AND dispatch_child_exit_signal IS NULL)
      OR (dispatch_outcome = 'acknowledged' AND dispatch_child_pid > 0 AND dispatch_child_token_sha256 ~ '^[a-f0-9]{64}$' AND (
        (dispatch_child_exit_at IS NULL AND dispatch_child_exit_code IS NULL AND dispatch_child_exit_signal IS NULL)
        OR (dispatch_child_exit_at >= dispatch_started_at
          AND (dispatch_child_exit_code IS NULL OR (dispatch_child_exit_code >= 0 AND dispatch_child_exit_signal IS NULL))
          AND (dispatch_child_exit_signal IS NULL OR dispatch_child_exit_signal ~ '^SIG[A-Z0-9]{1,20}$'))
      ))
    ))
  ) IS TRUE);

-- The UI renders only this allowlisted creation error, never the raw subprocess error.
ALTER TABLE first_open_execution_events
  DROP CONSTRAINT first_open_execution_events_error_code_check,
  ADD CONSTRAINT first_open_execution_events_error_code_check CHECK (error_code IN (
    'AccessDenied', 'CHILD_PROCESS_CREATION_FAILED', 'DATABASE_INITIALIZATION_FAILED', 'API_DEPLOYMENT_FAILED',
    'SELF_CHECK_FAILED', 'ACTIVATION_FAILED', 'RESULT_UNCONFIRMED'
  ));
