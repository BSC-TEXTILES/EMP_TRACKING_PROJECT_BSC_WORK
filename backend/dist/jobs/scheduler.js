import cron from 'node-cron';
import { config } from '../config.js';
import { execute, query, queryOne } from '../db/index.js';
import { AttendanceService } from '../services/AttendanceService.js';
import { BackupService } from '../services/BackupService.js';
import { DailyReportService } from '../services/DailyReportService.js';
import { EmployeeRequestService } from '../services/EmployeeRequestService.js';
import { SupportRequestService } from '../services/SupportRequestService.js';
import { FollowUpService } from '../services/FollowUpService.js';
import { HierarchyService } from '../services/HierarchyService.js';
import { KpiService } from '../services/KpiService.js';
import { MeetingService } from '../services/MeetingService.js';
import { TaskService } from '../services/TaskService.js';
import { TicketService } from '../services/TicketService.js';
import { ActivityService } from '../services/ActivityService.js';
import { FileService } from '../services/FileService.js';
import { WeeklyOffService } from '../services/WeeklyOffService.js';
import { processEmailQueue } from '../lib/mailer.js';
import { addDays, dayBounds, localTime, today } from '../lib/dates.js';
const running = new Set();
export async function runJob(name, task) {
    if (running.has(name))
        return;
    running.add(name);
    const started = await execute('INSERT INTO job_runs (job_name) VALUES (?)', [name]);
    try {
        const message = await task();
        await execute("UPDATE job_runs SET status = 'success', finished_at = NOW(3), message = ? WHERE id = ?", [
            message.slice(0, 255),
            started.insertId,
        ]);
    }
    catch (error) {
        console.error(`[jobs] ${name} failed`, error);
        await execute("UPDATE job_runs SET status = 'failed', finished_at = NOW(3), message = ? WHERE id = ?", [
            (error instanceof Error ? error.message : 'unknown error').slice(0, 255),
            started.insertId,
        ]);
    }
    finally {
        running.delete(name);
    }
}
const DAILY_TASKS_JOB = 'daily_store_sop_generation';
const DAILY_TASKS_TIME = '00:05';
/** Creates today's store tasks as "Who does what" says. Throws when a store failed, so job_runs shows it and a restart tries again. */
export function runDailyTasksJob() {
    return runJob(DAILY_TASKS_JOB, async () => {
        const { DailyTaskService } = await import('../services/DailyTaskService.js');
        const result = await DailyTaskService.generateDailyTasksForStore(null);
        if (result.failed.length > 0)
            throw new Error(`${result.createdTotal} tasks created, but not for: ${result.failed.join('; ')}`);
        return `${result.createdTotal} tasks for ${result.employeesCount} people, ${result.carriedForward} carried forward, ${result.needsPerson} task set(s) need a person`;
    });
}
/** After a start: makes the backup of last night if the server was off then. */
export async function catchUpBackup() {
    if (await BackupService.isDue())
        await runJob('database_backup', () => BackupService.nightly());
}
/** After a start: makes today's tasks if the server was off at 00:05. Does nothing when today's run already succeeded. */
export async function catchUpDailyTasks() {
    if (localTime() < DAILY_TASKS_TIME)
        return false;
    const day = dayBounds(today());
    const done = await queryOne("SELECT id FROM job_runs WHERE job_name = ? AND status = 'success' AND started_at >= ? AND started_at < ? LIMIT 1", [DAILY_TASKS_JOB, day.start, day.end]);
    if (done) {
        const { DailyTaskService } = await import('../services/DailyTaskService.js');
        await DailyTaskService.createBillerTasksAfterSwitch();
        await DailyTaskService.createSupplyTasksOnce();
        return false;
    }
    await runDailyTasksJob();
    return true;
}
/**
 * Background automations. Runs inside the API process; every run is recorded in
 * job_runs so administrators can audit automation activity.
 */
export function startJobs() {
    if (config.isTest)
        return;
    cron.schedule('20 3 * * *', () => {
        void runJob('activity_retention', async () => {
            const result = await ActivityService.purgeExpired(null, false);
            return `${result.removed} activity record(s) older than ${result.retentionDays} days removed`;
        });
    }, { timezone: config.timezone });
    cron.schedule('* * * * *', () => {
        void runJob('stale_calls', async () => {
            const { sweepStaleCalls } = await import('../routes/calls.js');
            const result = await sweepStaleCalls();
            return `${result.missed} unanswered call(s) marked missed, ${result.closed} abandoned call(s) closed`;
        });
    });
    cron.schedule('* * * * *', () => {
        void runJob('issue_escalation_sweep', async () => {
            const { IssueService } = await import('../services/IssueService.js');
            const result = await IssueService.runEscalationSweep();
            return `${result.remindersSent} reminder(s) sent, ${result.escalationsTriggered} auto-escalation(s) triggered`;
        });
    });
    cron.schedule('35 3 * * *', () => {
        void runJob('push_log_retention', async () => {
            const { PushService } = await import('../services/PushService.js');
            const removed = await PushService.pruneLog(30);
            return `${removed} push delivery log row(s) older than 30 days removed`;
        });
    }, { timezone: config.timezone });
    cron.schedule('*/5 * * * *', () => {
        void runJob('activity_stale_sessions', async () => {
            const closed = await ActivityService.closeStaleSessions();
            return `${closed} monitoring session(s) closed (agent disconnected, attendance closed or day ended)`;
        });
    });
    cron.schedule('45 23 * * *', () => {
        void runJob('activity_daily_summaries', async () => {
            const { ActivityAnalyticsService } = await import('../services/ActivityAnalyticsService.js');
            const generated = await ActivityAnalyticsService.generateAllDaily(today());
            return `${generated} daily activity summary(ies) generated`;
        });
    }, { timezone: config.timezone });
    cron.schedule('30 1 * * 1', () => {
        void runJob('activity_weekly_performance', async () => {
            const { ActivityAnalyticsService } = await import('../services/ActivityAnalyticsService.js');
            const lastWeek = addDays(today(), -7);
            const generated = await ActivityAnalyticsService.generateAllWeekly(lastWeek);
            return `${generated} preliminary weekly report(s) for the week of ${lastWeek}`;
        });
    }, { timezone: config.timezone });
    // Employee activity tracking: mark devices whose heartbeat stopped as offline,
    // close their sessions and raise alerts. Runs server-side, independent of any dashboard.
    cron.schedule('* * * * *', () => {
        void runJob('tracking_offline_sweep', async () => {
            const { TrackingWorker } = await import('../services/tracking/TrackingWorker.js');
            const changed = await TrackingWorker.sweepOffline();
            return `${changed} device(s) marked offline`;
        });
    });
    // Tracking retention: archive (gzip JSON lines) then delete rows past each location's retention period.
    cron.schedule('40 2 * * *', () => {
        void runJob('tracking_retention', async () => {
            const { TrackingWorker } = await import('../services/tracking/TrackingWorker.js');
            const result = await TrackingWorker.retention(null, false);
            return `${result.archiveFiles ?? 0} archive file(s) written`;
        });
    }, { timezone: config.timezone });
    cron.schedule('*/5 * * * *', () => {
        void runJob('overdue_and_sla', async () => {
            const overdue = await TaskService.markOverdue();
            const breached = await TicketService.escalateBreaches();
            const meetingReminders = await MeetingService.reminderJob();
            return `${overdue} overdue task(s), ${breached} SLA breach(es), ${meetingReminders} meeting reminder(s)`;
        });
    });
    cron.schedule('15 9 * * *', () => {
        void runJob('automatic_error_tickets', async () => {
            const result = await TicketService.automaticErrorDaily();
            return `${result.resolved} automatic error ticket(s) resolved after 7 quiet days, ${result.open} still open`;
        });
    }, { timezone: config.timezone });
    // Process email queue every 2 minutes with a small batch to respect provider rate limits (e.g., Hostinger)
    cron.schedule('*/2 * * * *', () => {
        void runJob('email_queue', async () => {
            const result = await processEmailQueue(10);
            return `${result.sent} sent, ${result.failed} retrying, ${result.skipped} skipped`;
        });
    });
    // Today's store tasks for every store, just after midnight. A missed run is made up at startup (catchUpDailyTasks).
    cron.schedule('5 0 * * *', () => {
        void runDailyTasksJob();
    }, { timezone: config.timezone });
    cron.schedule('*/10 * * * *', () => {
        void runJob('attendance_autoclose', async () => {
            const closed = await AttendanceService.autoCloseStaleSessions(16);
            return `${closed} stale attendance session(s) closed`;
        });
    });
    cron.schedule('10 18 * * 1-6', () => {
        void runJob('daily_report_reminder', async () => {
            const reminded = await DailyReportService.remindMissing();
            return `${reminded} daily report reminder(s) sent`;
        });
    }, { timezone: config.timezone });
    cron.schedule('0 2 1 * *', () => {
        void runJob('monthly_kpi_generation', async () => {
            const now = new Date();
            const previous = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
            const period = previous.toISOString().slice(0, 7);
            const admin = await queryOne(`SELECT e.id FROM employees e JOIN role_permissions rp ON rp.role_id = e.role_id
           JOIN permissions p ON p.id = rp.permission_id AND p.code = 'kpi.publish'
           WHERE e.status = 'active' LIMIT 1`);
            if (!admin)
                return 'no KPI administrator found';
            const { KpiService: service } = await import('../services/KpiService.js');
            const user = await import('../services/AuthService.js').then((m) => m.AuthService.buildUser(Number(admin.id)));
            if (!user)
                return 'KPI administrator could not be loaded';
            const result = await service.generate(period, user, undefined, true);
            return `generated ${result.generated} KPI record(s) for ${period}`;
        });
    }, { timezone: config.timezone });
    // Comp-off: credit any worked Sunday / holiday a live hook missed, then lapse expired credits.
    cron.schedule('45 0 * * *', () => {
        void runJob('comp_off_maintenance', async () => {
            const checked = await WeeklyOffService.reconcileRecent(7);
            const lapsed = await WeeklyOffService.expireCompOffs();
            return `${checked} worked weekly-off/holiday day(s) reconciled, ${lapsed} comp-off credit(s) lapsed`;
        });
    }, { timezone: config.timezone });
    // Lines follow store managers who joined or left through an import or a bulk change.
    cron.schedule('20 0 * * *', () => {
        void runJob('reporting-lines', async () => `${(await HierarchyService.ensureStructure()).reassigned} reporting line(s) changed`);
    }, { timezone: config.timezone });
    // A copy of the whole database, every night.
    cron.schedule('15 3 * * *', () => { void runJob('database_backup', () => BackupService.nightly()); }, { timezone: config.timezone });
    cron.schedule('45 9 * * *', () => { void runJob('morning_message_heads', async () => `${await FollowUpService.morning()} head(s) told`); }, { timezone: config.timezone });
    // Before the store closes: each head hears what is still open, later the managers hear which departments did not finish.
    cron.schedule('0 19 * * *', () => { void runJob('evening_reminder_heads', async () => `${await FollowUpService.remindHeads()} head(s) reminded`); }, { timezone: config.timezone });
    cron.schedule('30 20 * * *', () => { void runJob('evening_reminder_managers', async () => `${await FollowUpService.tellManagers()} store(s) told`); }, { timezone: config.timezone });
    // Requests without an answer for a day go to the next role. In the day only: nobody's phone rings at night.
    cron.schedule('15 9-20 * * *', () => { void runJob('request_escalation', async () => `${(await FollowUpService.escalate()) + (await SupportRequestService.escalate())} request(s) sent to the next role`); }, { timezone: config.timezone });
    // People whose approved last working day was yesterday leave the working lists.
    cron.schedule('10 0 * * *', () => {
        void runJob('resignations', async () => `${await EmployeeRequestService.applyDueResignations()} resignation(s) took effect`);
    }, { timezone: config.timezone });
    cron.schedule('30 0 * * *', () => {
        void runJob('housekeeping', async () => {
            const sessions = await execute('DELETE FROM employee_sessions WHERE expires_at < DATE_SUB(NOW(3), INTERVAL 30 DAY)');
            const otps = await execute('DELETE FROM otp_verifications WHERE created_at < DATE_SUB(NOW(3), INTERVAL 7 DAY)');
            const uploads = await FileService.cleanupExpiredSessions();
            await KpiService.monthlyReminder();
            return `${sessions.affectedRows} expired session(s), ${otps.affectedRows} stale OTP row(s), ${uploads} abandoned upload(s) removed`;
        });
    });
    cron.schedule('0 * * * *', () => {
        void runJob('kpi_reminder_check', async () => {
            await KpiService.monthlyReminder();
            const pending = await query("SELECT COUNT(*) AS total FROM leave_requests WHERE status IN ('pending_both', 'pending_hr') AND created_at < DATE_SUB(NOW(3), INTERVAL 2 DAY)");
            return `${Number(pending[0]?.total ?? 0)} leave request(s) awaiting HR for over 48h`;
        });
    });
    console.log(`[jobs] scheduler started (timezone ${config.timezone})`);
}
//# sourceMappingURL=scheduler.js.map