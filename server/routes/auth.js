/**
 * ============================================================================
 * 文件标识：server/routes/auth.js ｜ 认证与组织路由：登录（含行业选择）、行业清单、用户/角色/权限点、组织树、操作审计日志
 * ============================================================================
 * 【职责】认证与组织路由：登录（含行业选择）、行业清单、用户/角色/权限点、组织树、操作审计日志
 *
 * 【说明】本块由 `scripts/check-file-header.mjs` 的批量补标识生成：职责**取自人工补充**，
 *   不是新编的，原文保留在下面。人工完善时补三件事：
 *   这块解决什么问题 / 为什么这样设计 / 改它要注意什么。
 *
 * 【通用硬规矩】判据只有一处（不要在第二个地方再抄一遍条件）；
 *   改完跑 `node scripts/regress-all.mjs`（3 轮）与相关 `test-*.mjs`。
 * ============================================================================
 */

import { Router } from 'express'
import bcrypt from 'bcryptjs'
import { getDb, getDbFor, INDUSTRIES, DEFAULT_INDUSTRY, normalizeIndustry, runWithIndustry } from '../db/index.js'
import { ok, fail, bizFail, wrap, pageParams, paged, failFromError } from '../lib/http.js'
import { issueSessionCookies, clearSessionCookies, sessionTransport, crossSiteBrowserRequest } from '../middleware/session-transport.js'
import { signToken, JWT_SECRET, requireAuth, requireRole, ROLES, isDemoRoleAvailable, userPermissions, resolveOrgScope, permContext, roleInactiveNotice, splitRolesByStatus } from '../middleware/auth.js'
import { audit } from '../middleware/audit.js'
import { createAccount, updateAccount, changePassword, logoutAll, replaceRolePermissions, roleDeactivationImpact, deactivateRole, activateRole } from '../lib/account-security.js'
import { consumeLoginAttempt } from '../lib/login-throttle.js'

const r = Router()
// Public dummy verifier, never attached to an account; avoids the no-user fast path.
const DUMMY_PASSWORD_HASH = '$2a$12$Xue8lAEQUVLpH1eO2tZGU.4I/1wDNa4HP3PDE.pPntUqsau1FikYq'
const loginFailed = res => bizFail(res, { status: 401, code: 'AUTH_INVALID_CREDENTIALS', message: '账号或密码无效' })

r.post(
  '/login',
  wrap(async (req, res) => {
    // cookie 传输：登录会设置会话 Cookie，必须拒绝跨站浏览器发起的登录（登录 CSRF，ADR-0036）
    if (sessionTransport() === 'cookie' && crossSiteBrowserRequest(req)) return bizFail(res, { status: 403, code: 'CROSS_SITE_LOGIN_REJECTED', message: '不允许跨站登录请求' })
    const { username, password, industry, portal } = req.body || {}
    if (typeof username !== 'string' || !username.trim() || username.length > 64 || /[\u0000-\u001f\u007f]/u.test(username) ||
        typeof password !== 'string' || !password || Buffer.byteLength(password, 'utf8') > 1024) return fail(res, '账号与密码格式无效', 400, 'AUTH_INPUT_INVALID')
    // 行业码的判定**只有一处实现**（db/index.js 的 normalizeIndustry）：
    // 缺失 ⇒ 默认行业；给了非法码 ⇒ 抛（400 + INDUSTRY_CODE_INVALID，登录时选错行业就当场告诉他）。
    // 原来这里自己又抄了一遍 `INDUSTRIES[industry] ? industry : DEFAULT_INDUSTRY`
    // —— 同一个判据两份实现，以后只会改一处。
    const code = normalizeIndustry(industry)
    const { name: industryName, label: industryLabel, accountSetName, dealerPortal } = INDUSTRIES[code]
    const normalizedUsername = username.trim()
    let attempt
    try { attempt = consumeLoginAttempt({ industry: code, username: normalizedUsername, ip: req.ip }) } catch (e) {
      if (e.code === 'LOGIN_RATE_LIMITED') res.set('Retry-After', String(e.retryAfter))
      if (failFromError(res, e)) return
      throw e
    }
    // 预占（含账号桶 pending）已在上面原子完成；下面任何非成功出口都按失败定案（pending 转实），
    // 抛错也不例外（未定案的预占继续计数，fail closed）。成功才清账号桶里已定案的失败。
    let succeeded = false
    try {
      const db = getDbFor(code) // 按所选行业登录对应的库
      const before = db.prepare('SELECT * FROM users WHERE username=?').get(normalizedUsername)
      const matches = await bcrypt.compare(password, before?.password_hash || DUMMY_PASSWORD_HASH)
      const user = before ? db.prepare('SELECT * FROM users WHERE id=?').get(before.id) : null
      if (!matches || !user || user.status !== 'active' || user.password_hash !== before.password_hash || user.auth_version !== before.auth_version) return loginFailed(res)
      if (!isDemoRoleAvailable(code, user.role) || (portal === 'dealer' && (!dealerPortal || user.role !== 'dealer' || !user.dealer_id))) return loginFailed(res)
      db.prepare("UPDATE users SET last_login_at=datetime('now','localtime') WHERE id=?").run(user.id)
      const token = signToken(user, code)
      // 登录请求的 header 或旧 cookie 仍可能指向上一账套，审计跟随本次已验证的目标账套。
      runWithIndustry(code, () => audit({ user: { uid: user.id, name: user.name }, ip: req.ip }, {
        action: 'LOGIN', module: 'auth', entity: 'user', entityId: user.id, detail: code
      }))
      succeeded = true
      // cookie 传输（ADR-0036）：JWT 只进 HttpOnly Cookie，不出现在响应体；bearer 模式原样返回 token
      const viaCookie = issueSessionCookies(req, res, token, JWT_SECRET)
      return ok(res, {
        ...(viaCookie ? { transport: 'cookie' } : { token }),
        industry: code,
        industryName,
        industryLabel,
        accountSetName,
        user: {
          id: user.id,
          username: user.username,
          name: user.name,
          role: user.role,
          roleName: ROLES[user.role] || user.role,
          dept: user.dept,
          dealer_id: user.dealer_id,
          store_id: user.store_id,
          industry: code,
          industryName,
          accountSetName
        },
        // AF10：停用角色的披露。登录**不**因此拒绝（不新增 4xx）：账号本身仍有效，只是权限变少；
        // 拒绝会让管理员停用一个角色就把持有它的人整号锁在门外（连看提示、改密码都做不到），而权限门本来就逐请求拒绝。
        ...roleInactiveNotice(db, user.id, user.role),
        expiresIn: '12h'
      })
    } finally { attempt.settle(succeeded) }
  })
)

// 登录的账套目录。保留旧字段及隐藏测试账套的标记，兼容已有客户端。
r.get('/industries', (_req, res) =>
  ok(res, Object.values(INDUSTRIES).map(({ code, name, label, accountSetName, visible, dealerPortal }) => ({ code, name, label, accountSetName, visible: visible !== false, dealerPortal })))
)

r.get(
  '/me',
  requireAuth,
  wrap((req, res) => {
    const db = getDb()
    const u = db
      .prepare('SELECT id, username, name, role, dept, phone, dealer_id, store_id, org_id, data_scope, last_login_at FROM users WHERE id=?')
      .get(req.user.uid)
    if (!u) return fail(res, '用户不存在', 404)
    const org = u.org_id
      ? db.prepare('SELECT id, code, name, short_name, type, level, path, currency, region FROM orgs WHERE id=?').get(u.org_id)
      : null
    const scope = resolveOrgScope(db, { uid: u.id, role: u.role })
    const industry = typeof req.user.industry === 'string' && Object.hasOwn(INDUSTRIES, req.user.industry)
      ? req.user.industry : DEFAULT_INDUSTRY
    return ok(res, {
      ...u,
      roleName: ROLES[u.role] || u.role,
      org,
      permissions: userPermissions(db, u.id, u.role),
      ...roleInactiveNotice(db, u.id, u.role),
      orgScope: {
        scope: scope.scope,
        orgId: scope.orgId,
        orgCount: scope.orgIds ? scope.orgIds.length : null,
        dealerId: scope.dealerId ?? null
      },
      industry,
      industryName: INDUSTRIES[industry].name,
      accountSetName: INDUSTRIES[industry].accountSetName
    })
  })
)

r.get(
  '/roles',
  requireAuth,
  wrap((_req, res) => ok(res, Object.entries(ROLES).map(([k, v]) => ({ code: k, name: v }))))
)

r.get(
  '/users',
  requireAuth,
  requireRole('admin'),
  wrap((req, res) => {
    const db = getDb()
    const { page, pageSize, offset } = pageParams(req)
    const kw = req.query.keyword ? `%${req.query.keyword}%` : null
    const where = kw ? 'WHERE (u.username LIKE ? OR u.name LIKE ?)' : ''
    const params = kw ? [kw, kw] : []
    const total = db.prepare(`SELECT COUNT(*) c FROM users u ${where}`).get(...params).c
    const rows = db
      .prepare(
        `SELECT u.id,u.username,u.name,u.role,u.dept,u.phone,u.dealer_id,u.store_id,u.status,u.last_login_at,u.created_at,
                d.name AS dealer_name, s.name AS store_name,
                CASE WHEN u.role='admin' OR EXISTS (SELECT 1 FROM roles rr WHERE rr.code=u.role AND rr.status='active') THEN 'active' ELSE 'inactive' END AS role_status
         FROM users u LEFT JOIN dealers d ON d.id=u.dealer_id LEFT JOIN stores s ON s.id=u.store_id
         ${where}
         ORDER BY u.id LIMIT ? OFFSET ?`
      )
      .all(...params, pageSize, offset)
    return paged(res, { rows, total, page, pageSize })
  })
)

r.post(
  '/users',
  requireAuth,
  requireRole('admin'),
  wrap(async (req, res) => ok(res, await createAccount(getDb(), req.user, req.body, { ip: req.ip })))
)

r.put(
  '/users/:id',
  requireAuth,
  requireRole('admin'),
  wrap(async (req, res) => ok(res, await updateAccount(getDb(), req.user, Number(req.params.id), req.body, { ip: req.ip })))
)

r.post(
  '/change-password',
  requireAuth,
  wrap(async (req, res) => {
    const result = await changePassword(getDb(), req.user, req.body?.oldPassword, req.body?.newPassword, { ip: req.ip })
    clearSessionCookies(req, res) // cookie 传输：全部会话已失效，Cookie 一并清掉；bearer 模式空操作
    return ok(res, result)
  })
)

r.post(
  '/logout-all',
  requireAuth,
  wrap((req, res) => {
    const result = logoutAll(getDb(), req.user, { ip: req.ip })
    clearSessionCookies(req, res)
    return ok(res, result)
  })
)

r.get(
  '/audit-logs',
  requireAuth,
  requireRole('admin'),
  wrap((req, res) => {
    const db = getDb()
    const { page, pageSize, offset } = pageParams(req)
    const total = db.prepare('SELECT COUNT(*) c FROM audit_logs').get().c
    const rows = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ? OFFSET ?').all(pageSize, offset)
    return paged(res, { rows, total, page, pageSize })
  })
)

// ============================================================
// 模块 05：组织与权限
// ============================================================

/** 组织树（按当前用户的数据范围裁剪，并保留祖先让树连贯） */
r.get(
  '/org-tree',
  requireAuth,
  wrap((req, res) => {
    const db = getDb()
    const scope = resolveOrgScope(db, req.user)
    const rows = db
      .prepare(
        "SELECT id,code,name,short_name,type,parent_id,level,path,is_legal,owner_org_id,currency,region,tax_region,brand_id FROM orgs WHERE id<>0 AND status='active' ORDER BY path"
      )
      .all()

    let allowIds = null
    if (scope.scope !== 'all') {
      allowIds = new Set(scope.orgIds || [])
      if (scope.scope === 'dealer' && scope.dealerId) {
        const d = db.prepare('SELECT org_id FROM dealers WHERE id=?').get(scope.dealerId)
        if (d?.org_id) allowIds.add(d.org_id)
      }
      // 补齐祖先节点，否则前端拼不出完整层级
      for (const o of rows) {
        if (!allowIds.has(o.id)) continue
        for (const seg of String(o.path || '').split('/').filter(Boolean)) allowIds.add(Number(seg))
      }
    }

    const kept = allowIds ? rows.filter((o) => allowIds.has(o.id)) : rows
    const byId = new Map(kept.map((o) => [o.id, { ...o, is_legal: !!o.is_legal, children: [] }]))
    const tree = []
    for (const o of byId.values()) {
      if (o.parent_id != null && byId.has(o.parent_id)) byId.get(o.parent_id).children.push(o)
      else tree.push(o)
    }
    return ok(res, {
      tree,
      total: kept.length,
      scope: { scope: scope.scope, orgId: scope.orgId, orgCount: scope.orgIds ? scope.orgIds.length : null }
    })
  })
)

/** 权限点字典 */
r.get(
  '/permissions',
  requireAuth,
  wrap((_req, res) => {
    const rows = getDb().prepare('SELECT code,name,module,category FROM permissions ORDER BY sort_order').all()
    const byModule = {}
    for (const p of rows) (byModule[p.module] ||= []).push(p)
    return ok(res, { list: rows, byModule })
  })
)

/** 当前用户的有效权限（前端据此渲染菜单与按钮） */
r.get(
  '/my-permissions',
  requireAuth,
  wrap((req, res) => {
    const db = getDb()
    const perms = userPermissions(db, req.user.uid, req.user.role)
    return ok(res, { permissions: perms, orgScope: resolveOrgScope(db, req.user) })
  })
)

/** 范围名 → 面向业务人员的一句话含义（"我能看到什么"）；口径见 ADR-0015/0017/0026/0027 */
const SCOPE_LABELS = { all: '全部数据', subtree: '本组织及下级', org: '仅本组织', self: '仅本人', dealer: '仅本经销商', none: '无（未关联组织）' }
const MY_SCOPE_NAME_LIMIT = 20

/**
 * 当前用户的有效数据范围（只读，只描述调用者自己）。
 * 判据只有一处：`resolveOrgScope`。本处只把结果翻成可读结构，不另算一套范围。
 * 不返回：其他用户、范围外组织的名称或 id、门店/经销商的其它字段。
 */
function describeMyScope(db, user) {
  const row = db
    .prepare('SELECT role, org_id, data_scope, dealer_id, store_id FROM users WHERE id=?')
    .get(user.uid)
  const role = row?.role || user.role
  const isAdmin = permContext(db, user).isSuper
  const eff = resolveOrgScope(db, user)
  // AG10（ADR-0051 补充 4）：说明按生效（active）角色生成；停用的主角色不再提供默认范围（与 resolveOrgScope 同口径）
  const { active: rolesEffective, inactive: rolesInactive } = splitRolesByStatus(db, user.uid, role)
  const primaryActive = isAdmin || rolesEffective.includes(role)
  const roleDefault = primaryActive ? db.prepare('SELECT data_scope FROM roles WHERE code=?').get(role)?.data_scope || null : null
  const nameOf = (c) => ROLES[c] || db.prepare('SELECT name FROM roles WHERE code=?').get(c)?.name || c
  const userScope = row?.data_scope && row.data_scope !== '' ? row.data_scope : null

  const org = row?.org_id ? db.prepare('SELECT id, name FROM orgs WHERE id=?').get(row.org_id) || null : null
  const store = row?.store_id ? db.prepare('SELECT id, name FROM stores WHERE id=?').get(row.store_id) || null : null
  const dealerId = eff.dealerId ?? row?.dealer_id ?? null
  const dealer = dealerId ? db.prepare('SELECT id, name FROM dealers WHERE id=?').get(dealerId) || null : null

  const source = isAdmin ? 'admin' : !userScope && !primaryActive ? 'role_inactive' : eff.scope === 'none' ? 'no_org' : userScope ? 'user' : 'role_default'

  const inScope = { all: false, count: null, names: [], truncated: false }
  if (isAdmin || (eff.scope === 'all' && !eff.orgIds)) inScope.all = true
  else if (Array.isArray(eff.orgIds)) {
    inScope.count = eff.orgIds.length
    inScope.names = db
      .prepare('SELECT name FROM orgs WHERE id IN (SELECT value FROM json_each(?)) ORDER BY path, id LIMIT ?')
      .all(JSON.stringify(eff.orgIds), MY_SCOPE_NAME_LIMIT)
      .map((o) => o.name)
    inScope.truncated = inScope.count > inScope.names.length
  }

  const ex = []
  const label = SCOPE_LABELS[eff.scope] || eff.scope
  ex.push(`你当前生效的数据范围是「${label}」${source === 'role_default' ? '（来自角色默认）' : source === 'user' ? '（管理员为你的账号单独设置）' : source === 'admin' ? '（管理员账号）' : source === 'role_inactive' ? '（主角色已停用，未采用角色默认）' : ''}。`)
  if (eff.scope === 'all') {
    ex.push('可以看到所有组织的数据，包括归属为空的单据；没有按组织的隐藏。')
  } else if (eff.scope === 'subtree') {
    ex.push(`只能看到「${org?.name || '所属组织'}」及其下级共 ${inScope.count} 个组织的数据。其它组织的列表行与合计不会出现，直接打开其详情会提示"不存在"（404），这是有意不暴露存在性。`)
  } else if (eff.scope === 'org') {
    ex.push(`只能看到「${org?.name || '所属组织'}」这一个组织的数据，不含其下级组织。`)
  } else if (eff.scope === 'self') {
    ex.push(`数据范围为「仅本人」。目前组织范围型的业务接口（采购链、销售、订货中心等）按你所属的「${org?.name || '所属组织'}」这一个组织过滤，并不按创建人再细分；是否更窄取决于具体页面。`)
  } else if (eff.scope === 'dealer') {
    if (dealer && role === 'dealer') ex.push(`经销商账号：只看绑定经销商「${dealer.name}」自己的数据。按组织划分的内部页面（采购链等）对你不可用。`)
    else if (dealer) ex.push(`账号绑定了经销商「${dealer.name}」，但你不是经销商角色：销售、订货中心等按组织划分的接口对"仅本经销商"范围的内部账号返回空，绑定本身不会让你看到该经销商的订单。`)
    else ex.push('数据范围为「仅本经销商」，但账号未绑定经销商，因此看不到任何数据。请联系管理员绑定经销商。')
  } else if (source === 'role_inactive') {
    ex.push('主角色已停用且账号没有单独设置的数据范围，按"空范围不等于全库"的原则，数据范围为空（按组织划分的列表会是空的，返回 200 与空列表）。请联系管理员恢复角色，或为账号单独设置数据范围。')
  } else {
    if (role === 'store' || role === 'dealer') ex.push('账号没有所属组织；门店 / 经销商角色按绑定的门店或经销商访问自己的数据，不依赖所属组织。按组织划分的内部页面对你为空或不可用。')
    else ex.push('账号没有关联所属组织，按"空范围不等于全库"的原则，组织范围型列表会是空的（返回 200 与空列表，不是报错）。请联系管理员为你设置所属组织，或调整数据范围。')
  }
  // 谁贡献了哪个要素：数据范围的角色默认只来自主角色；附加角色只贡献功能权限
  if (!isAdmin || rolesEffective.length) ex.push(rolesEffective.length ? `你当前的生效角色：${rolesEffective.map(nameOf).join('、')}。本说明只按这些启用中的角色生成。` : '你当前没有生效角色：被授予的角色均已停用，因此没有任何功能权限。')
  if (!isAdmin && rolesInactive.length) {
    ex.push(`已停用的角色（其权限与默认范围不再生效）：${rolesInactive.map(nameOf).join('、')}。`)
    if (rolesInactive.includes(role)) ex.push(`你的主角色「${nameOf(role)}」已停用：它的默认数据范围不再计入，数据范围只看管理员为账号单独设置的值（若有），没有则为空范围。`)
  }
  if (!isAdmin && source === 'role_default') ex.push(`数据范围的角色默认来自主角色「${nameOf(role)}」。`)
  const secondary = rolesEffective.filter((c) => c !== role)
  if (!isAdmin && secondary.length) ex.push(`附加角色（${secondary.map(nameOf).join('、')}）只贡献功能权限，不改变数据范围。`)
  if (store) ex.push(`账号绑定了门店「${store.name}」：门店类角色只处理本门店的数据。`)
  if (!isAdmin && eff.scope !== 'all') ex.push('"没有权限"与"范围内没有数据"是两回事：前者是 403（角色缺权限点），后者是 200 加空列表。')

  return {
    role,
    role_name: ROLES[role] || role,
    is_admin: isAdmin,
    data_scope_effective: eff.scope,
    data_scope_source: source,
    user_data_scope: userScope,
    role_default_scope: roleDefault,
    org,
    org_ids_in_scope: inScope,
    store,
    dealer,
    explanations: ex,
    roles_effective: rolesEffective,
    ...roleInactiveNotice(db, user.uid, role)
  }
}

/** 当前用户的有效数据范围与白话解释（Z6；只读、只含调用者自己的信息） */
r.get(
  '/my-scope',
  requireAuth,
  wrap((req, res) => ok(res, describeMyScope(getDb(), req.user)))
)

/** 角色及其权限（管理员） */
r.get(
  '/roles-permissions',
  requireAuth,
  requireRole('admin'),
  wrap((_req, res) => {
    const db = getDb()
    const roles = db.prepare('SELECT * FROM roles ORDER BY sort_order').all()
    const map = {}
    for (const rp of db.prepare('SELECT role_code, perm_code FROM role_permissions').all()) {
      ;(map[rp.role_code] ||= []).push(rp.perm_code)
    }
    return ok(res, roles.map((r) => ({ ...r, permissions: map[r.code] || [] })))
  })
)

/** 编辑角色权限（管理员） */
r.put(
  '/roles/:code/permissions',
  requireAuth,
  requireRole('admin'),
  wrap((req, res) => ok(res, replaceRolePermissions(getDb(), req.user, req.params.code, req.body?.permissions, { ip: req.ip })))
)

/** 停用角色的影响预告（管理员；AH10）：受影响账号数 N 与其中主角色为此角色的 M，只含编号不含账号名 */
r.get(
  '/roles/:code/deactivation-impact',
  requireAuth,
  requireRole('admin'),
  wrap((req, res) => ok(res, roleDeactivationImpact(getDb(), req.params.code)))
)

/** 停用角色（管理员；AH10）：必须带 confirm_affected，与事务内现算的受影响人数一致，否则 409 ROLE_IMPACT_CHANGED */
r.post(
  '/roles/:code/deactivate',
  requireAuth,
  requireRole('admin'),
  wrap((req, res) => ok(res, deactivateRole(getDb(), req.user, req.params.code, req.body?.confirm_affected, { ip: req.ip, confirmPrimary: req.body?.confirm_primary })))
)

/** 启用角色（管理员；AH10） */
r.post(
  '/roles/:code/activate',
  requireAuth,
  requireRole('admin'),
  wrap((req, res) => ok(res, activateRole(getDb(), req.user, req.params.code, { ip: req.ip })))
)

/**
 * 组织档案（平铺全表）。
 * ADR-0028：admin / 全局范围账号拿全量；其余账号只拿 `resolveOrgScope` 圈定的组织（经销商加上自己的挂靠组织），
 * 空范围 ⇒ 空列表（空范围不许变成全库）。与 `/org-tree` 不同：这里不补祖先节点——平铺档案不需要拼层级，
 * 补祖先等于把范围外的上级组织档案（负责人 / 路径）也交出去。
 */
r.get(
  '/orgs',
  requireAuth,
  wrap((req, res) => {
    const db = getDb()
    const { type, keyword } = req.query
    const scope = resolveOrgScope(db, req.user)
    let sql = 'SELECT * FROM orgs WHERE id<>0'
    const params = []
    if (scope.scope !== 'all') {
      const ids = new Set((scope.orgIds || []).map(Number).filter(Number.isFinite))
      if (scope.scope === 'dealer' && scope.dealerId) {
        const d = db.prepare('SELECT org_id FROM dealers WHERE id=?').get(scope.dealerId)
        if (d?.org_id) ids.add(Number(d.org_id))
      }
      if (!ids.size) return ok(res, [])
      sql += ` AND id IN (${[...ids].map(() => '?').join(',')})`
      params.push(...ids)
    }
    if (type) { sql += ' AND type=?'; params.push(type) }
    if (keyword) { sql += ' AND (name LIKE ? OR code LIKE ?)'; params.push(`%${keyword}%`, `%${keyword}%`) }
    sql += ' ORDER BY path'
    return ok(res, db.prepare(sql).all(...params))
  })
)

export default r
