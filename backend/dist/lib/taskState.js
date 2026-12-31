/** For a query on tasks `t`. Nobody has worked on it: no progress, start, hand-in, proof, number, sub-task, time, extension or real comment. */
export const UNTOUCHED = `t.archived_at IS NULL AND t.progress = 0 AND t.status IN ('assigned','not_started','delayed','overdue')
  AND t.submitted_at IS NULL AND t.completed_at IS NULL AND t.approved_at IS NULL AND t.acknowledged_at IS NULL AND t.rejection_reason IS NULL
  AND t.evidence_file_id IS NULL AND t.photo_evidence_url IS NULL AND t.metric_value IS NULL
  AND NOT EXISTS (SELECT 1 FROM task_assignments x WHERE x.task_id = t.id AND (x.status <> 'assigned' OR x.accepted_at IS NOT NULL OR x.started_at IS NOT NULL
    OR x.completed_at IS NOT NULL OR x.completion_note IS NOT NULL OR x.time_spent_minutes > 0))
  AND NOT EXISTS (SELECT 1 FROM task_comments x WHERE x.task_id = t.id AND x.body NOT LIKE 'Task carried forward to %. Original due date: %')
  AND NOT EXISTS (SELECT 1 FROM task_attachments x WHERE x.task_id = t.id)
  AND NOT EXISTS (SELECT 1 FROM task_time_logs x WHERE x.task_id = t.id)
  AND NOT EXISTS (SELECT 1 FROM task_subtasks x WHERE x.task_id = t.id)
  AND NOT EXISTS (SELECT 1 FROM task_deadline_extensions x WHERE x.task_id = t.id)`;
//# sourceMappingURL=taskState.js.map