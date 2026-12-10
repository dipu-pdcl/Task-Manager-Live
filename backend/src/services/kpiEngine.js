import { db } from '../db.js';
import { dateRangeFromKey } from '../utils.js';

const KPI_CONFIG_CACHE = new Map();
let cacheVersion = 0;

export function invalidateKpiConfigCache() {
  cacheVersion++;
  KPI_CONFIG_CACHE.clear();
}

export function getKpiConfig() {
  if (KPI_CONFIG_CACHE.has(cacheVersion)) {
    return KPI_CONFIG_CACHE.get(cacheVersion);
  }
  const rules = db.prepare(`
    SELECT rule_key, rule_name, rule_category, points, enabled, description
    FROM kpi_config
    ORDER BY rule_category, rule_name
  `).all();
  const config = {};
  for (const r of rules) {
    config[r.rule_key] = {
      rule_key: r.rule_key,
      rule_name: r.rule_name,
      rule_category: r.rule_category,
      points: r.points,
      enabled: r.enabled === 1,
      description: r.description,
    };
  }
  KPI_CONFIG_CACHE.set(cacheVersion, config);
  return config;
}

export function getKpiRule(ruleKey) {
  const config = getKpiConfig();
  const rule = config[ruleKey];
  return rule?.enabled ? rule.points : 0;
}

// ---------------------------------------------------------------------------
// Aggregated leaderboard: computes every active user's KPI in one pass using
// a handful of set-based SQL queries instead of N users × 6+ queries plus
// one query per done task for the self-task check.
//
// Per (user, task) relationship we decide:
//   isCreator      -> task.created_by === userId
//   isAssignee     -> user is an assignee of the task
//   assigneeDone   -> that assignee row is status=done & completed_at set
//   isSelf         -> task.is_self_task = 1
//
// Scoring rules (preserved from the original calculateUserKpi):
//   completed / onTime / overdueCount / hours            -> only assigneeDone
//   isSelf && isCreator && assigneeDone                  -> self_task
//   else: isCreator                                      -> create_task
//   else: assigneeDone                                   -> assignee_task
//   assigneeDone                                         -> task_bonus
//   isCreator && !isSelf                                 -> create_task_bonus
//   overdue (completed after due_date, task or creator)  -> overdue_task penalty
//   project created in range                             -> create_project points
//   daily task awards in range                           -> daily_task_complete / daily_task_overdue
// ---------------------------------------------------------------------------

export function calculateAllUsersKpi(fromDate, toDate) {
  const users = db.prepare(`
    SELECT u.id, u.name, u.role, u.avatar, u.email,
      t.name AS team_name, d.name AS department_name
    FROM users u 
    LEFT JOIN teams t ON t.id = u.team_id 
    LEFT JOIN departments d ON d.id = u.department_id
    WHERE u.is_active = 1 AND u.role != 'super_admin'
    ORDER BY u.name
  `).all();

  const byId = new Map();
  const result = users.map((u) => {
    const row = {
      ...u,
      kpiBreakdown: {},
      kpiTotal: 0,
      score: 0,
      completionRate: 0,
      avgCompletionHours: 0,
      completed: 0,
      onTime: 0,
      overdueCount: 0,
      penalties: 0,
      _hoursSum: 0,
    };
    byId.set(u.id, row);
    return row;
  });

  const config = getKpiConfig();
  const rule = (key) => { const r = config[key]; return r?.enabled ? r.points : 0; };

  // ---- Completed tasks: one row per (user, task) relationship --------------
  // Assignee rows (carry completion status).
  const doneRows = db.prepare(`
    SELECT ta.user_id AS uid, t.id AS task_id, t.is_self_task AS is_self,
      t.created_by, t.due_date, t.completed_at, t.created_at,
      CASE WHEN ta.status = 'done' AND ta.completed_at IS NOT NULL THEN 1 ELSE 0 END AS assignee_done,
      1 AS is_assignee
    FROM tasks t
    JOIN task_assignees ta ON ta.task_id = t.id
    WHERE t.status = 'done' AND t.completed_at IS NOT NULL
      AND date(t.completed_at) >= date(?) AND date(t.completed_at) <= date(?)
      AND t.archived = 0
  `).all(fromDate, toDate);

  // Creator-only rows (users who created a task but are not an assignee of it).
  const creatorRows = db.prepare(`
    SELECT t.created_by AS uid, t.id AS task_id, t.is_self_task AS is_self,
      t.created_by, t.due_date, t.completed_at, t.created_at,
      0 AS assignee_done, 0 AS is_assignee
    FROM tasks t
    WHERE t.status = 'done' AND t.completed_at IS NOT NULL
      AND date(t.completed_at) >= date(?) AND date(t.completed_at) <= date(?)
      AND t.archived = 0 AND t.created_by IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM task_assignees ta WHERE ta.task_id = t.id AND ta.user_id = t.created_by
      )
  `).all(fromDate, toDate);

  for (const row of [...doneRows, ...creatorRows]) {
    const u = byId.get(row.uid);
    if (!u) continue;

    const isCreator = row.created_by === row.uid;
    const assigneeDone = row.is_assignee === 1 && row.assignee_done === 1;
    const isSelf = row.is_self === 1;

    if (assigneeDone) {
      u.completed += 1;
      const dueDate = row.due_date;
      const completedAt = row.completed_at;
      if (dueDate && completedAt && completedAt <= `${dueDate} 23:59:59`) u.onTime += 1;
      else if (dueDate) u.overdueCount += 1;
      if (row.created_at && completedAt) {
        u._hoursSum += (new Date(completedAt) - new Date(row.created_at)) / (1000 * 60 * 60);
      }
    }

    if (isSelf && isCreator && assigneeDone) {
      const points = rule('self_task');
      if (points !== 0) {
        u.kpiBreakdown['self_task'] = (u.kpiBreakdown['self_task'] || 0) + points;
        u.kpiTotal += points;
      }
    } else {
      if (isCreator) {
        const points = rule('create_task');
        if (points !== 0) {
          u.kpiBreakdown['create_task'] = (u.kpiBreakdown['create_task'] || 0) + points;
          u.kpiTotal += points;
        }
      }
      if (assigneeDone) {
        const points = rule('assignee_task');
        if (points !== 0) {
          u.kpiBreakdown['assignee_task'] = (u.kpiBreakdown['assignee_task'] || 0) + points;
          u.kpiTotal += points;
        }
      }
    }

    if (assigneeDone) {
      const bonus = rule('task_bonus');
      if (bonus !== 0) {
        u.kpiBreakdown['task_bonus'] = (u.kpiBreakdown['task_bonus'] || 0) + bonus;
        u.kpiTotal += bonus;
      }
    }

    if (isCreator && !isSelf) {
      const createBonus = rule('create_task_bonus');
      if (createBonus !== 0) {
        u.kpiBreakdown['create_task_bonus'] = (u.kpiBreakdown['create_task_bonus'] || 0) + createBonus;
        u.kpiTotal += createBonus;
      }
    }
  }

  // ---- Project creation points -------------------------------------------
  const projects = db.prepare(`
    SELECT p.created_by AS uid, COUNT(*) AS c
    FROM projects p
    WHERE p.archived = 0
      AND date(p.created_at) >= date(?) AND date(p.created_at) <= date(?)
    GROUP BY p.created_by
  `).all(fromDate, toDate);
  const projectPoints = rule('create_project');
  if (projectPoints !== 0) {
    for (const p of projects) {
      const u = byId.get(p.uid);
      if (!u) continue;
      u.kpiBreakdown['create_project'] = (u.kpiBreakdown['create_project'] || 0) + projectPoints * p.c;
      u.kpiTotal += projectPoints * p.c;
    }
  }

  // ---- Overdue task penalties (task or creator completed after due date) --
  const overdueRows = db.prepare(`
    SELECT uid, COUNT(*) AS c FROM (
      SELECT ta.user_id AS uid, t.id AS task_id FROM tasks t
      JOIN task_assignees ta ON ta.task_id = t.id
      WHERE t.status = 'done' AND t.completed_at IS NOT NULL AND t.due_date IS NOT NULL
        AND date(t.completed_at) > date(t.due_date)
        AND date(t.completed_at) >= date(?) AND date(t.completed_at) <= date(?)
        AND t.archived = 0
      UNION
      SELECT t.created_by AS uid, t.id AS task_id FROM tasks t
      WHERE t.status = 'done' AND t.completed_at IS NOT NULL AND t.due_date IS NOT NULL
        AND date(t.completed_at) > date(t.due_date)
        AND date(t.completed_at) >= date(?) AND date(t.completed_at) <= date(?)
        AND t.archived = 0 AND t.created_by IS NOT NULL
    )
    GROUP BY uid
  `).all(fromDate, toDate, fromDate, toDate);
  const overduePenalty = rule('overdue_task');
  if (overduePenalty !== 0) {
    for (const o of overdueRows) {
      const u = byId.get(o.uid);
      if (!u) continue;
      u.kpiBreakdown['overdue_task'] = (u.kpiBreakdown['overdue_task'] || 0) + overduePenalty * o.c;
      u.kpiTotal += overduePenalty * o.c;
    }
  }

  // ---- Daily task awards -------------------------------------------------
  const dailyAwards = db.prepare(`
    SELECT a.user_id AS uid, SUM(a.points) AS total
    FROM daily_task_awards a
    JOIN daily_tasks dt ON dt.id = a.task_id
    WHERE dt.task_date >= date(?) AND dt.task_date <= date(?)
    GROUP BY a.user_id
  `).all(fromDate, toDate);
  for (const d of dailyAwards) {
    const u = byId.get(d.uid);
    if (!u) continue;
    let dailyDone = 0;
    let dailyMissed = 0;
    if (d.total >= 0) dailyDone = d.total; else dailyMissed = d.total;
    u.kpiTotal += d.total;
    if (dailyDone !== 0) u.kpiBreakdown['daily_task_complete'] = (u.kpiBreakdown['daily_task_complete'] || 0) + dailyDone;
    if (dailyMissed !== 0) u.kpiBreakdown['daily_task_overdue'] = (u.kpiBreakdown['daily_task_overdue'] || 0) + dailyMissed;
  }

  // ---- Task counts (total / done assigned tasks) -------------------------
  const taskCounts = db.prepare(`
    SELECT ta.user_id AS uid,
      COUNT(*) AS total,
      SUM(CASE WHEN t.status = 'done' THEN 1 ELSE 0 END) AS done
    FROM task_assignees ta
    JOIN tasks t ON t.id = ta.task_id
    WHERE t.archived = 0
    GROUP BY ta.user_id
  `).all();
  for (const c of taskCounts) {
    const u = byId.get(c.uid);
    if (!u) continue;
    u.completionRate = Number(c.total) > 0 ? Math.round((Number(c.done) / Number(c.total)) * 100) : 0;
  }

  // ---- Finalize penalties, score alias and ranks --------------------------
  for (const u of result) {
    u.penalties = Object.values(u.kpiBreakdown).reduce((sum, v) => sum + (v < 0 ? Math.abs(v) : 0), 0);
    u.score = u.kpiTotal;
    u.avgCompletionHours = u.completed > 0 ? Math.round((u._hoursSum / u.completed) * 10) / 10 : 0;
    delete u._hoursSum;
  }

  return result.sort((a, b) => b.kpiTotal - a.kpiTotal).map((u, i) => ({ ...u, kpiRank: i + 1 }));
}

// Single-user KPI: a lookup into the aggregated leaderboard so `/kpi/me` does
// not recompute the full leaderboard again.
export function calculateUserKpi(userId, fromDate, toDate) {
  const all = calculateAllUsersKpi(fromDate, toDate);
  const u = all.find((x) => x.id === userId);
  if (!u) {
    return {
      breakdown: {}, totalPoints: 0, points: 0, score: 0,
      completionRate: 0, avgCompletionHours: 0, completed: 0,
      onTime: 0, overdueCount: 0, penalties: 0,
    };
  }
  return {
    breakdown: u.kpiBreakdown,
    totalPoints: u.kpiTotal,
    points: u.kpiTotal,
    score: u.kpiTotal,
    completionRate: u.completionRate,
    avgCompletionHours: u.avgCompletionHours,
    completed: u.completed,
    onTime: u.onTime,
    overdueCount: u.overdueCount,
    penalties: u.penalties,
  };
}

export function calculateUserKpiForPeriod(userId, period = 'month') {
  const range = dateRangeFromKey(period);
  return calculateUserKpi(userId, range.start, range.end);
}

export function calculateAllUsersKpiForPeriod(period = 'month') {
  const range = dateRangeFromKey(period);
  return calculateAllUsersKpi(range.start, range.end);
}

export function getKpiConfigRules() {
  return getKpiConfig();
}

// Stub for recording KPI transactions - logs to console
export function recordKpiTransaction(data) {
  console.log('[KPI] Transaction:', data);
  return { ok: true };
}

// Cache for getCompletedTasksWithKpi
const TASK_KPI_CACHE = new Map();
let taskKpiCacheVersion = 0;

export function invalidateTaskKpiCache() {
  taskKpiCacheVersion++;
  TASK_KPI_CACHE.clear();
}

export function calculateTaskKpi(task, userId, assigneeIds) {
  const config = getKpiConfig();
  const isCreator = task.created_by === userId;
  const isAssignee = assigneeIds.includes(userId);
  const isSelf = task.is_self_task === 1;
   
  const transactions = [];
   
  if (isSelf && isCreator && isAssignee) {
    const points = getKpiRule('self_task');
    if (points !== 0) {
      transactions.push({
        userId,
        ruleKey: 'self_task',
        ruleName: config.self_task?.rule_name || 'Self Task Completion',
        points,
        configValue: points,
        configEnabled: config.self_task?.enabled ?? true,
        reason: 'Self task completion'
      });
    }
  } else {
    if (isCreator) {
      const points = getKpiRule('create_task');
      if (points !== 0) {
        transactions.push({
          userId,
          ruleKey: 'create_task',
          ruleName: config.create_task?.rule_name || 'Create New Task',
          points,
          configValue: points,
          configEnabled: config.create_task?.enabled ?? true,
          reason: 'Task creation'
        });
      }
    }
    if (isAssignee) {
      const points = getKpiRule('assignee_task');
      if (points !== 0) {
        transactions.push({
          userId,
          ruleKey: 'assignee_task',
          ruleName: config.assignee_task?.rule_name || 'Task Completion (Assignee)',
          points,
          configValue: points,
          configEnabled: config.assignee_task?.enabled ?? true,
          reason: 'Task completion as assignee'
        });
      }
    }
  }
   
  if (isAssignee || (isCreator && isAssignee)) {
    const bonus = getKpiRule('task_bonus');
    if (bonus !== 0) {
      transactions.push({
        userId,
        ruleKey: 'task_bonus',
        ruleName: config.task_bonus?.rule_name || 'Task Completion Bonus',
        points: bonus,
        configValue: bonus,
        configEnabled: config.task_bonus?.enabled ?? true,
        reason: 'Task completion bonus'
      });
    }
  }
   
  if (isCreator && !isSelf) {
    const createBonus = getKpiRule('create_task_bonus');
    if (createBonus !== 0) {
      transactions.push({
        userId,
        ruleKey: 'create_task_bonus',
        ruleName: config.create_task_bonus?.rule_name || 'Task Creation',
        points: createBonus,
        configValue: createBonus,
        configEnabled: config.create_task_bonus?.enabled ?? true,
        reason: 'Task creation bonus'
      });
    }
  }
   
  const dueDate = task.due_date;
  const completedAt = task.completed_at;
  if (dueDate && completedAt && completedAt > `${dueDate} 23:59:59`) {
    const penalty = getKpiRule('overdue_task');
    if (penalty !== 0) {
      transactions.push({
        userId,
        ruleKey: 'overdue_task',
        ruleName: config.overdue_task?.rule_name || 'Overdue Task Penalty',
        points: penalty,
        configValue: penalty,
        configEnabled: config.overdue_task?.enabled ?? true,
        reason: 'Overdue task penalty'
      });
    }
  }
   
  return { transactions };
}

// Get all completed tasks with KPI points in a date range (for efficient monthly/yearly aggregation)
export function getCompletedTasksWithKpi(fromDate, toDate) {
  const cacheKey = `${fromDate}:${toDate}:${taskKpiCacheVersion}`;
  if (TASK_KPI_CACHE.has(cacheKey)) {
    return TASK_KPI_CACHE.get(cacheKey);
  }
   
  const config = getKpiConfig();
   
  const tasks = db.prepare(`
    SELECT t.id, t.completed_at, t.due_date, t.created_by, t.created_at,
      u.id as user_id, u.name as user_name, u.role, u.email,
      tm.name as team_name, d.name as department_name,
      CASE WHEN ta.user_id IS NOT NULL THEN 1 ELSE 0 END as is_assignee,
      ta.completed_at as assignee_completed_at,
      ta.status as assignee_status,
      t.is_self_task
    FROM tasks t
    LEFT JOIN task_assignees ta ON ta.task_id = t.id
    LEFT JOIN users u ON u.id = COALESCE(ta.user_id, t.created_by)
    LEFT JOIN teams tm ON tm.id = u.team_id
    LEFT JOIN departments d ON d.id = u.department_id
    WHERE t.status = 'done' 
    AND t.completed_at IS NOT NULL
    AND date(t.completed_at) >= date(?)
    AND date(t.completed_at) <= date(?)
    AND t.archived = 0
    AND u.is_active = 1
    AND u.role != 'super_admin'
  `).all(fromDate, toDate);
  
  const taskKpiMap = new Map();
   
  for (const task of tasks) {
    const userId = task.user_id;
    const isCreator = task.created_by === userId;
    const isAssignee = task.is_assignee === 1;
    const assigneeCompleted = isAssignee && task.assignee_completed_at && task.assignee_status === 'done';
    const isSelf = task.is_self_task === 1;
    
    if (!assigneeCompleted && !(isCreator && assigneeCompleted)) continue;
    
    let points = 0;
    const breakdown = {};
    
    if (isSelf && isCreator && assigneeCompleted) {
      const p = getKpiRule('self_task');
      if (p !== 0) { breakdown['self_task'] = p; points += p; }
    } else {
      if (isCreator) {
        const p = getKpiRule('create_task');
        if (p !== 0) { breakdown['create_task'] = p; points += p; }
      }
      if (assigneeCompleted) {
        const p = getKpiRule('assignee_task');
        if (p !== 0) { breakdown['assignee_task'] = p; points += p; }
      }
    }
    
    if (assigneeCompleted || (isCreator && assigneeCompleted)) {
      const bonus = getKpiRule('task_bonus');
      if (bonus !== 0) { breakdown['task_bonus'] = bonus; points += bonus; }
    }
    
    if (isCreator && !isSelf) {
      const createBonus = getKpiRule('create_task_bonus');
      if (createBonus !== 0) { breakdown['create_task_bonus'] = createBonus; points += createBonus; }
    }
    
    const dueDate = task.due_date;
    const completedAt = task.completed_at;
    if (dueDate && completedAt && completedAt > `${dueDate} 23:59:59`) {
      const penalty = getKpiRule('overdue_task');
      if (penalty !== 0) { breakdown['overdue_task'] = penalty; points += penalty; }
    }
    
    const key = `${userId}-${task.id}`;
    taskKpiMap.set(key, {
      userId,
      userName: task.user_name,
      role: task.role,
      email: task.email,
      team: task.team_name || '—',
      branch: task.department_name || '—',
      completedAt: task.completed_at,
      createdAt: task.created_at,
      points,
      breakdown,
      completed: 1,
      onTime: dueDate && completedAt && completedAt <= `${dueDate} 23:59:59` ? 1 : 0,
      overdue: dueDate && completedAt && completedAt > `${dueDate} 23:59:59` ? 1 : 0,
      hours: task.created_at && completedAt ? (new Date(completedAt) - new Date(task.created_at)) / (1000 * 60 * 60) : 0,
    });
  }
  
  const result = Array.from(taskKpiMap.values());
  TASK_KPI_CACHE.set(cacheKey, result);
  return result;
}
