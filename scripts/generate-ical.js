#!/usr/bin/env node
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync, unlinkSync, existsSync } from 'fs'
import { basename, join, resolve, dirname } from 'path'
import { fileURLToPath } from 'url'
import ical from 'ical-generator'
import { buildBwfSubscriptions } from './lib/bwf-subscriptions.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const EVENTS_DIR = join(ROOT, 'events')
const ICAL_DIR = join(ROOT, 'ical')
const SEASONAL_FOOTBALL_SOURCE_IDS = new Set(['epl', 'bundesliga', 'laliga', 'seriea', 'ligue1', 'ucl', 'uel', 'uecl'])
const TEAM_CALENDAR_SOURCE_IDS = new Set(['nba', 'cba', 'epl', 'csl', 'bundesliga', 'laliga', 'seriea', 'ligue1', 'ucl', 'uel', 'uecl', 'worldcup-qualifiers-afc'])
const DEFAULT_TIMEZONE = 'Asia/Shanghai'
const INTERNATIONAL_SCHEDULE_IDS = new Set(['fortnite', 'pokemon-go', 'world-marathon-majors'])
const LEGACY_ICAL_ALIASES = {
  f1: [{ id: 'f1-2026' }],
  worldcup: [{ id: 'worldcup-2026', eventIdForUid: legacyWorldcupEventId }],
}

// source.id → subcategory 映射（用于 ical 目录细分）
const SUBCATEGORY_MAP = {
  // Holiday subscriptions retain the category-root URL used by existing regions.
  'mo-public-holidays': null,
  'ph-public-holidays': null,
  'nz-public-holidays': null,
  // football
  epl: 'football',
  laliga: 'football',
  bundesliga: 'football',
  seriea: 'football',
  ligue1: 'football',
  ucl: 'football',
  uel: 'football',
  uecl: 'football',
  csl: 'football',
  worldcup: 'football',
  'worldcup-qualifiers-afc': 'football',
  // basketball
  nba: 'basketball',
  cba: 'basketball',
  // tennis
  'australian-open': 'tennis',
  'roland-garros': 'tennis',
  wimbledon: 'tennis',
  'us-open': 'tennis',
  atp: 'tennis',
  wta: 'tennis',
  // badminton
  'bwf-world-tour': 'badminton',
  'bwf-majors': 'badminton',
  // snooker
  'snooker-majors': 'snooker',
  'snooker-uk-championship': 'snooker',
  'snooker-masters': 'snooker',
  'snooker-world-championship': 'snooker',
  // volleyball
  'vnl-women': 'volleyball',
  'vnl-men': 'volleyball',
  // table tennis
  wtt: 'table-tennis',
  'ittf-majors': 'table-tennis',
  // motorsport
  f1: 'motorsport',
  motogp: 'motorsport',
  wec: 'motorsport',
  // running
  'beijing-marathon': 'running',
  'shanghai-marathon': 'running',
  'shenzhen-marathon': 'running',
  'xiamen-marathon': 'running',
  'guangzhou-marathon': 'running',
  'hangzhou-marathon': 'running',
  'world-marathon-majors': 'running',
  // esports (gaming)
  'cs2-tournaments': 'esports',
  lpl: 'esports',
  kpl: 'esports',
  'lol-international': 'esports',
  'dota2-esports': 'esports',
  'valorant-esports': 'esports',
  'vct-cn': 'esports',
  // astronomy (other)
  'astronomical-events': 'astronomy',
  // gacha (gaming)
  'genshin-impact': 'gacha',
  'honkai-star-rail': 'gacha',
  'honkai-impact-3rd': 'gacha',
  'arknights': 'gacha',
  'fgo': 'gacha',
  'reverse1999': 'gacha',
  'love-and-deepspace': 'gacha',
  'arknights-endfield': 'gacha',
  'neverness-to-everness': 'gacha',
  'infinity-nikki': 'gacha',
  'nikke-cn': 'gacha',
  'final-fantasy-xiv': 'updates',
  fortnite: 'updates',
  'pokemon-go': 'updates',
  // platform (gaming)
  'epic-free': 'platform',
  'pc-game-pass': 'platform',
  'steam-sales': 'platform',
  'console-showcases': 'platform',
}

function getSubcategory(source) {
  if (isPsPlusSource(source.id)) return 'platform'
  return SUBCATEGORY_MAP[source.id] ?? null
}

function isPsPlusSource(id) {
  return /^ps-plus-[a-z]{2}$/.test(id)
}

// 语言模式：通过环境变量 LANG 控制，支持 'zh' (默认) 和 'en'
const LANG = process.env.LANG === 'en' ? 'en' : 'zh'
const IS_EN = LANG === 'en'
const ONLY_SOURCE_ID = process.env.SOURCE_ID?.trim()

mkdirSync(ICAL_DIR, { recursive: true })

const writtenIcalFiles = new Set()
const keptIcalFiles = new Set()

function listIcalFiles(dir) {
  if (!existsSync(dir)) return []
  const files = []
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry)
    if (statSync(fullPath).isDirectory()) files.push(...listIcalFiles(fullPath))
    else if (entry.endsWith('.ics')) files.push(fullPath)
  }
  return files
}

function icsOwnedBySource(filename, sourceId) {
  const stem = filename.endsWith('.ics') ? filename.slice(0, -4) : filename
  const owner = sourceIdsByLength.find(id => stem === id || stem.startsWith(`${id}-`))
  if (owner) return owner === sourceId
  return stem === sourceId || stem === `${sourceId}-en` || stem.startsWith(`${sourceId}-`)
}

function keepExistingIcalForSource(sourceId) {
  for (const file of listIcalFiles(ICAL_DIR)) {
    if (icsOwnedBySource(basename(file), sourceId)) keptIcalFiles.add(file)
  }
}

function pruneStaleIcalFiles() {
  for (const file of listIcalFiles(ICAL_DIR)) {
    if (ONLY_SOURCE_ID && !icsOwnedBySource(basename(file), ONLY_SOURCE_ID)) continue
    if (!writtenIcalFiles.has(file) && !keptIcalFiles.has(file)) unlinkSync(file)
  }
}

function sourceIcalDir(source) {
  const category = source.category ?? 'other'
  const subcategory = getSubcategory(source)
  const dir = subcategory
    ? join(ICAL_DIR, category, subcategory)
    : join(ICAL_DIR, category)
  mkdirSync(dir, { recursive: true })
  return dir
}

function writeCalendar(source, filename, calendar) {
  const dest = join(sourceIcalDir(source), filename)
  writeFileSync(dest, calendar.toString(), 'utf8')
  writtenIcalFiles.add(dest)
}

function writeSourceCalendars(source, events) {
  const calZh = createCalendar(source, events)
  writeCalendar(source, `${source.id}.ics`, calZh)

  if (source.name_en) {
    const calEn = createCalendar(source, events, { lang: 'en' })
    writeCalendar(source, `${source.id}-en.ics`, calEn)
  }

  for (const alias of LEGACY_ICAL_ALIASES[source.id] ?? []) {
    const aliasZh = createCalendar(source, events, {
      productId: alias.id,
      url: `https://koyomi.cast/sources/${source.id}`,
      eventIdForUid: alias.eventIdForUid,
    })
    writeCalendar(source, `${alias.id}.ics`, aliasZh)

    if (source.name_en) {
      const aliasEn = createCalendar(source, events, {
        productId: alias.id,
        url: `https://koyomi.cast/sources/${source.id}`,
        eventIdForUid: alias.eventIdForUid,
        lang: 'en',
      })
      writeCalendar(source, `${alias.id}-en.ics`, aliasEn)
    }
  }
}

function collectJsonFiles(dir) {
  const files = []
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry)
    if (statSync(fullPath).isDirectory()) {
      files.push(...collectJsonFiles(fullPath))
    } else if (entry.endsWith('.json')) {
      files.push(fullPath)
    }
  }
  return files
}

function parseDateParts(dateStr) {
  const [year, month, day] = dateStr.split('-').map(Number)
  return { year, month, day }
}

function parseTimeParts(timeStr = '00:00') {
  const [hour, minute, second = 0] = timeStr.split(':').map(Number)
  return { hour, minute, second }
}

function pad2(value) {
  return String(value).padStart(2, '0')
}

function formatIsoDate(date) {
  return [
    date.getUTCFullYear(),
    pad2(date.getUTCMonth() + 1),
    pad2(date.getUTCDate()),
  ].join('-')
}

function formatIsoTime(date) {
  return [
    pad2(date.getUTCHours()),
    pad2(date.getUTCMinutes()),
    pad2(date.getUTCSeconds()),
  ].join(':')
}

function addDays(dateStr, days) {
  const { year, month, day } = parseDateParts(dateStr)
  const date = new Date(Date.UTC(year, month - 1, day + days))
  return formatIsoDate(date)
}

function inferTimeKind(event) {
  if (event.time_kind ?? event.timeKind) return event.time_kind ?? event.timeKind
  const endDate = event.end_date ?? event.endDate
  const hasRange = Boolean(endDate && endDate !== event.date)
  if (event.time && hasRange) return 'datetime_range'
  if (event.time) return 'datetime'
  if (hasRange || event.type === 'range') return 'date_range'
  return 'date'
}

function isTimedEvent(event) {
  const kind = inferTimeKind(event)
  return kind === 'datetime' || kind === 'datetime_range'
}

function eventTimezone(event) {
  return event.timezone ?? DEFAULT_TIMEZONE
}

// Minimal Luxon-compatible wall-clock object for ical-generator.
// Native Date would be formatted in the Node process timezone and drift.
class WallClockDateTime {
  constructor(dateStr, timeStr = '00:00') {
    const { year, month, day } = parseDateParts(dateStr)
    const { hour, minute, second } = parseTimeParts(timeStr)
    this.year = year
    this.month = month
    this.day = day
    this.hour = hour
    this.minute = minute
    this.second = second
    this.isValid = true
    this.zone = { type: 'koyomi-wall-clock' }
  }

  setZone() {
    return this
  }

  toFormat(format) {
    if (format === 'yyyyLLdd') {
      return `${this.year}${pad2(this.month)}${pad2(this.day)}`
    }
    if (format === 'HHmmss') {
      return `${pad2(this.hour)}${pad2(this.minute)}${pad2(this.second)}`
    }
    throw new Error(`Unsupported date format: ${format}`)
  }

  toJSDate() {
    return new Date(Date.UTC(
      this.year,
      this.month - 1,
      this.day,
      this.hour,
      this.minute,
      this.second,
    ))
  }

  toJSON() {
    return `${this.year}-${pad2(this.month)}-${pad2(this.day)}T${pad2(this.hour)}:${pad2(this.minute)}:${pad2(this.second)}`
  }

  addMinutes(minutes) {
    const date = this.toJSDate()
    date.setUTCMinutes(date.getUTCMinutes() + minutes)
    return new WallClockDateTime(formatIsoDate(date), formatIsoTime(date))
  }
}

function wallClockDateTime(dateStr, timeStr = '00:00') {
  return new WallClockDateTime(dateStr, timeStr)
}

function wallTimeToUtc(wall, timeZone) {
  const format = new Intl.DateTimeFormat('sv-SE', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  })
  const offsetAt = instant => Date.parse(`${format.format(instant).replace(' ', 'T')}Z`) - instant
  const local = wall.toJSDate().getTime()
  const dayMs = 86_400_000
  const before = local - offsetAt(local - dayMs)
  const after = local - offsetAt(local + dayMs)
  if (before === after || before + offsetAt(before) === local) return new Date(before)
  if (after + offsetAt(after) === local) return new Date(after)
  return new Date(Math.max(before, after))
}

function stampForEvent(event) {
  const date = event.last_verified ?? event.date
  return wallClockDateTime(date)
}

function legacyWorldcupEventId(event) {
  return event.id
    .replace(/^worldcup-2026-(\d{2}-\d{2}-)/, 'wc2026-2026-$1')
    .replace(/^worldcup-2026-/, 'wc2026-')
}

function currentSeasonYear() {
  const now = new Date()
  return now.getMonth() < 6 ? now.getFullYear() - 1 : now.getFullYear()
}

function recentCompletedCutoff(days = 30) {
  const d = new Date()
  d.setDate(d.getDate() - days)
  return d.toISOString().slice(0, 10)
}

function eventEndDate(event) {
  return event.end_date ?? event.endDate ?? event.date
}

function eventsForCalendar(source) {
  const events = source.events ?? []
  const cutoff = recentCompletedCutoff()
  const rollingEvents = events.filter(event => eventEndDate(event) >= cutoff)

  if (rollingEvents.length > 0) return rollingEvents

  if (SEASONAL_FOOTBALL_SOURCE_IDS.has(source.id)) {
    const season = currentSeasonYear()
    return events.filter(event => event.year >= season)
  }

  return []
}

function collectTeams(events, catalog = []) {
  const teams = new Map()
  for (const event of [...catalog.map(team => ({ teams: { home: team } })), ...events]) {
    for (const side of ['home', 'away']) {
      const team = event.teams?.[side]
      if (!team?.id || !team?.name) continue
      const previous = teams.get(team.id)
      const nameKey = value => String(value).normalize('NFKD').replace(/\p{M}/gu, '')
        .toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, '')
      if (previous && nameKey(previous.nameEn) !== nameKey(team.name_en ?? team.name)) {
        throw new Error(`conflicting team identity ${team.id}: ${previous.nameEn} / ${team.name_en ?? team.name}`)
      }
      teams.set(team.id, {
        id: team.id,
        code: team.code ?? team.id.toUpperCase(),
        name: team.name,
        nameEn: team.name_en ?? team.name,
      })
    }
  }
  return Array.from(teams.values()).sort((a, b) => a.id.localeCompare(b.id))
}

function eventIncludesTeam(event, teamId) {
  return event.teams?.home?.id === teamId || event.teams?.away?.id === teamId
}

function teamEventSummary(event, team, isEn = false) {
  const home = event.teams?.home
  const away = event.teams?.away
  if (!home || !away) return eventName(event, isEn)

  const isHome = home.id === team.id
  const opponent = isHome ? away : home
  const opponentName = isEn ? (opponent.name_en ?? opponent.name) : opponent.name
  const teamName = isEn ? (team.nameEn ?? team.name) : team.name
  const marker = isHome ? 'vs' : '@'
  const phase = isEn
    ? event.details_en?.Phase ?? event.details_en?.['阶段'] ?? event.details?.Phase ?? ''
    : event.details?.['阶段'] ?? event.details?.['赛段'] ?? ''
  const prefix = phase ? `${phase} · ` : ''
  return `${prefix}${teamName} ${marker} ${opponentName}`
}

// 获取事件名称（根据语言）
function eventName(event, isEn = false) {
  if (isEn && event.name_en) return event.name_en
  return event.name
}

// 获取事件描述（根据语言）
function eventDescription(event, isEn = false) {
  if (isEn && event.description_en) return event.description_en
  return event.description ?? ''
}

function gameTitle(game, isEn = false) {
  const translated = isEn ? [game.title_en, game.title].find(value => typeof value === 'string' && value.trim() && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(value))
    ?? (game.provider_id ? `Game ${game.provider_id}` : 'Game') : game.title_zh ?? game.title
  return game.release_kind === 'early-access' ? `${translated}${isEn ? ' (Early Access)' : '（抢先体验）'}` : translated
}

function rawgReleaseSummary(event, isEn = false) {
  const games = event.games ?? []
  if (games.length === 0) return eventName(event, isEn)

  const firstTitle = gameTitle(games[0], isEn)

  if (games.length === 1) {
    return isEn ? `${firstTitle} release` : `${firstTitle} 发售`
  }

  const more = games.length - 1

  return isEn
    ? `${firstTitle} + ${more} more ${more === 1 ? 'release' : 'releases'}`
    : `${firstTitle} 等 ${games.length} 款发售`
}

function englishCopy(value) {
  return typeof value === 'string' && value.trim() && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(value) ? value.trim() : undefined
}

function bannerItemLabel(item, isEn = false) {
  const name = isEn ? englishCopy(item.name_en) ?? englishCopy(item.name) : item.name
  if (!name) return ''
  const title = isEn ? englishCopy(item.title) : item.title
  const base = title ? `${title}·${name}` : name
  const meta = [item.path, item.element, item.weapon_type].filter(value => value && (!isEn || englishCopy(value))).join('·')
  return meta ? `${base}（${meta}）` : base
}

function bannerTypeLabel(type, isEn = false) {
  const labels = {
    character: isEn ? 'Character' : '角色',
    agent: isEn ? 'Agent' : '代理人',
    weapon: isEn ? 'Weapon' : '武器',
    w_engine: isEn ? 'W-Engine' : '音擎',
    light_cone: isEn ? 'Light Cone' : '光锥',
    bangboo: isEn ? 'Bangboo' : '邦布',
    standard: isEn ? 'Standard' : '常驻',
    collaboration: isEn ? 'Collaboration' : '联动',
    other: isEn ? 'Banner' : '卡池',
  }
  return labels[type] ?? labels.other
}

function bannerDescription(event, isEn = false) {
  const banners = event.banners ?? []
  if (banners.length === 0) return ''

  return banners.map((banner, index) => {
    const primaryItems = banner.featured_5 ?? banner.featured_s ?? []
    const secondaryItems = banner.featured_4 ?? banner.featured_a ?? []
    const bannerName = (isEn ? englishCopy(banner.name_en) ?? englishCopy(banner.name) : banner.name) ?? bannerTypeLabel(banner.type, isEn)
    const type = event.game?.game_id === 'arknights' ? (isEn ? 'Operator' : '干员')
      : event.game?.game_id === 'love-and-deepspace' ? (isEn ? 'Memory' : '思念') : bannerTypeLabel(banner.type, isEn)
    const lines = [`${index + 1}. ${bannerName}${isEn ? ' (' : '（'}${type}${isEn ? ')' : '）'}`]
    if (banner.starts_at && banner.ends_at) {
      lines.push(`${banner.starts_at.replace('T', ' ')} – ${banner.ends_at.replace('T', ' ')} (${isEn ? 'Beijing Time' : '北京时间'})`)
    }
    const appendItems = (items, fallback, rosterKind = banner.roster_kind) => {
      const groups = new Map()
      for (const item of items) {
        const name = bannerItemLabel(item, isEn)
        let rarity = item.rarity ?? fallback
        if (event.game?.game_id === 'zenless-zone-zero') rarity = Number(rarity) === 5 || rarity === 'S' ? 'S' : 'A'
        const kind = event.game?.game_id === 'fgo' && item.kind === 'other' ? 'essence' : ''
        const key = `${rarity}:${kind}`
        if (!groups.has(key)) groups.set(key, { rarity, kind, names: [] })
        groups.get(key).names.push(name)
      }
      for (const { rarity, kind, names } of groups.values()) {
        const visible = names.filter(Boolean)
        const missing = names.length - visible.length
        if (missing) visible.push(`+${missing}`)
        const rank = /^[SAB]$/.test(String(rarity))
        const roster = rosterKind === 'available' ? (isEn ? 'available' : '可获得')
          : rosterKind === 'selectable' ? (isEn ? 'selectable' : '可选') : (isEn ? 'rate-up' : 'UP')
        const label = rarity == null ? roster : rarity === 'SSR' ? `SSR ${roster}`
          : rarity === 'star-crown' ? `${isEn ? 'Star Crown' : '星冕'} ${roster}`
          : isEn ? `${rarity}-${rank ? 'rank' : 'star'} ${roster}` : `${rarity}${rank ? '级' : '星'} ${roster}`
        const itemType = kind ? isEn ? ' Craft Essences' : ' 礼装' : ''
        lines.push(`${label}${itemType}: ${visible.join(' / ')}`)
      }
    }
    const explicitOutfitRarity = event.game?.game_id === 'infinity-nikki'
    appendItems(primaryItems, explicitOutfitRarity ? undefined : banner.featured_s ? 'S' : 5)
    appendItems(secondaryItems, explicitOutfitRarity ? undefined : banner.featured_a ? 'A' : 4, banner.secondary_roster_kind ?? banner.roster_kind)
    return lines.join('\n')
  }).join('\n')
}

function gameMetaDescription(event, isEn = false) {
  if (!event.game) return ''

  if (event.game.game_id === 'final-fantasy-xiv') {
    const details = isEn ? event.details_en : event.details
    return [
      details?.end_note,
      details?.scheduled_start_time && (isEn ? `Announced opening: ${details.scheduled_start_time}` : `预计开放：${details.scheduled_start_time}，以维护后的实际开放为准`),
      details?.anchor_url,
    ].filter(Boolean).join('\n')
  }

  const labels = isEn
    ? { version: 'Version', phase: 'Phase', sourceKind: 'Type', source: event.verified_by === 'official' ? 'Official source' : 'Source' }
    : { version: '版本', phase: '阶段', sourceKind: '类型', source: event.verified_by === 'official' ? '官方来源' : '来源' }
  const lines = []
  if (event.game.version && (!isEn || englishCopy(event.game.version))) lines.push(`${labels.version}: ${event.game.version}`)
  if (event.game.phase) lines.push(`${labels.phase}: ${event.game.phase}`)
  if (event.game.source_kind) lines.push(`${labels.sourceKind}: ${event.game.source_kind}`)
  const sourceTitle = isEn ? englishCopy(event.details_en?.official_notice) ?? englishCopy(event.game.source_title) : event.game.source_title
  if (sourceTitle) lines.push(`${labels.source}: ${sourceTitle}`)
  return lines.join('\n')
}

// 获取源名称（根据语言）
function sourceName(source, isEn = false) {
  if (isEn && source.name_en) return source.name_en
  return source.name
}

// 获取源描述（根据语言）
function sourceDescription(source, isEn = false) {
  if (isEn && source.description_en) return source.description_en
  return source.description ?? ''
}

function createCalendar(source, events, options = {}) {
  const isEn = options.lang === 'en'
  const isPsPlus = isPsPlusSource(source.id)
  const internationalSchedule = INTERNATIONAL_SCHEDULE_IDS.has(source.id)
  const serializeInUtc = isPsPlus || internationalSchedule
  const calendarTimezone = source.timezone ?? events.find(event => event.timezone)?.timezone ?? DEFAULT_TIMEZONE
  const cal = ical({
    name: options.name ?? sourceName(source, isEn),
    description: options.description ?? sourceDescription(source, isEn) ?? '',
    prodId: { company: 'Koyomi Cast', product: options.productId ?? source.id },
    url: options.url ?? `https://koyomi.cast/sources/${source.id}`,
    timezone: serializeInUtc ? null : calendarTimezone,
  })

  for (const event of events) {
    const tz = eventTimezone(event)
    const endDateStr = event.end_date ?? event.endDate ?? event.date
    const endTimeStr = event.end_time ?? event.endTime ?? event.time
    // Retain the date-only period and add a precise deadline when the update
    // start has no known hour. Never substitute estimated maintenance completion.
    const deadlineOnly = !event.time && Boolean(event.end_time ?? event.endTime)
      && ['版本更新后', '官方未注明开始时刻'].includes(event.details?.start_time)
      && ['banner', 'activity'].includes(event.game?.source_kind)
    const ffxivDeadline = source.id === 'final-fantasy-xiv' && event.game?.source_kind === 'activity'
      && Boolean(event.end_time ?? event.endTime)
    const hasTime = isTimedEvent(event)
    const useUtc = serializeInUtc && hasTime

    const start = wallClockDateTime(event.date, event.time)
    let end

    if (hasTime) {
      const startOnly = (internationalSchedule || event.game || event.scopeOnly || event.details?.snooker_match_id || source.id === 'worldcup-qualifiers-afc' || source.id === 'vct-cn'
        || (isPsPlus && event.type === 'deadline'))
        && !event.end_date && !event.endDate && !event.end_time && !event.endTime
      end = startOnly ? null : inferTimeKind(event) === 'datetime_range'
        ? wallClockDateTime(endDateStr, endTimeStr) : start.addMinutes(60)
      // Clamp only events with an end; game milestones remain instants.
      if (end && end.toJSDate() <= start.toJSDate()) {
        end = start.addMinutes(60)
      }
    } else {
      // All-day: end is the day after the last day (iCal exclusive end)
      end = wallClockDateTime(addDays(endDateStr, 1))
    }

    // 去掉 event.name 中的年份前缀，避免重复（如「2026年报名开始」→「报名开始」）
    // 支持格式：2026年 / 2026 / 2027 等任意 4 位年份 + 可选「年」字 + 可选空格
    // 保护跨赛季格式如「2025-26」，要求年份后不能紧跟数字或连字符
    const rawEventName = options.summaryForEvent?.(event)
      ?? (source.id === 'rawg-releases' ? rawgReleaseSummary(event, isEn) : eventName(event, isEn))
    const shortEventName = rawEventName.replace(/^\d{4}(?:年|\s*)(?![\d-])/u, '')
    const summary = source.id === 'rawg-releases'
      ? shortEventName
      : `${options.calendarName ?? sourceName(source, isEn)} · ${shortEventName}`

    // 构建描述内容
    const description = eventDescription(event, isEn)
    const descParts = (source.id === 'final-fantasy-xiv' && description === rawEventName)
      || ((isPsPlus || source.id === 'pc-game-pass') && event.games?.length)
      ? [] : [description]

    // 比分信息
    if (event.result && event.details?.['主场'] && event.details?.['客场']) {
      const nbaEnglish = isEn && source.id === 'nba'
      const home = nbaEnglish ? englishCopy(event.teams?.home?.name_en) ?? 'Home' : event.details['主场']
      const away = nbaEnglish ? englishCopy(event.teams?.away?.name_en) ?? 'Away' : event.details['客场']
      const scoreLabel = isEn ? 'Score' : '比分'
      descParts.push(
        `${scoreLabel}: ${home} ${event.result.home_score} - ${event.result.away_score} ${away}`
      )
    }

    // 游戏列表
    if (event.games?.length) {
      const gamesLabel = source.id === 'rawg-releases'
        ? (isEn ? 'Releases this day:' : '当天发售：')
        : source.id === 'pc-game-pass' ? (isEn ? 'Leaving PC Game Pass:' : '退出 PC Game Pass 的游戏：')
        : isPsPlus ? (isEn ? 'Monthly games:' : '本月游戏：') : (isEn ? 'Games this week:' : '本周游戏：')
      descParts.push(
        gamesLabel + '\n' + event.games.map((g, i) => {
          const title = gameTitle(g, isEn)
          const priceLabel = isEn ? 'Original price' : '原价'
          const meta = []
          if (g.platforms?.length) meta.push(g.platforms.join(' / '))
          if (g.original_price) meta.push(`${priceLabel} ${g.original_price}`)
          if (g.metacritic != null) meta.push(`Metacritic ${g.metacritic}`)
          if (g.rawg_rating != null) meta.push(`RAWG ${g.rawg_rating}`)
          const url = isPsPlus ? g.store_url ?? g.source_url : undefined
          const localUrl = url && !isEn ? url.replace('/en-hk/', '/zh-hant-hk/') : url
          return `${i + 1}. ${title}${meta.length ? ` (${meta.join(' · ')})` : ''}${localUrl ? `\n${localUrl}` : ''}`
        }).join('\n')
      )
    }

    const gameMeta = gameMetaDescription(event, isEn)
    if (gameMeta) descParts.push(gameMeta)

    const banners = bannerDescription(event, isEn)
    if (banners) {
      descParts.push(isEn ? `Banners:\n${banners}` : `卡池信息：\n${banners}`)
    }

    // 详情键值对
    if (event.details && source.id !== 'final-fantasy-xiv') {
      const detailsForLocale = isEn ? (event.details_en ?? event.details) : event.details
      descParts.push(
        Object.entries(detailsForLocale).filter(([key, value]) => !key.startsWith('bwf_') && !key.startsWith('snooker_')
          && !['version_anchor_url', 'version_end_date'].includes(key)
          && (!isEn || (englishCopy(key) && englishCopy(String(value))))).map(([k, v]) => `${k}: ${v}`).join('\n')
      )
    }

    const sourceLink = event.game?.source_url ?? event.url ?? source.source_url
    if (sourceLink) descParts.push(`${isEn ? 'Source' : '来源'}: ${new URL(sourceLink).href}`)

    const calendarEvent = {
      id: `${options.productId ?? source.id}-${options.eventIdForUid?.(event) ?? event.id}@koyomi.cast`,
      start: useUtc ? wallTimeToUtc(start, tz) : start,
      end: useUtc && end ? wallTimeToUtc(end, tz) : end,
      stamp: serializeInUtc ? stampForEvent(event).toJSDate() : stampForEvent(event),
      allDay: !hasTime,
      timezone: hasTime && !useUtc && tz !== 'UTC' ? tz : null,
      summary,
      description: descParts.filter(Boolean).join('\n\n'),
      url: event.url ?? source.source_url ?? `https://koyomi.cast/sources/${source.id}`,
      status: event.status === 'cancelled' ? 'CANCELLED' : event.status === 'planned' ? 'TENTATIVE' : 'CONFIRMED',
      categories: [{ name: options.calendarName ?? sourceName(source, isEn) }],
    }
    cal.createEvent(calendarEvent)
    if (deadlineOnly || ffxivDeadline) {
      const deadline = wallClockDateTime(endDateStr, endTimeStr)
      cal.createEvent({
        ...calendarEvent,
        id: calendarEvent.id.replace('@koyomi.cast', '-deadline@koyomi.cast'),
        start: deadline,
        end: ffxivDeadline ? null : deadline.addMinutes(1),
        allDay: false,
        timezone: tz !== 'UTC' ? tz : null,
        summary: `${summary}${isEn ? ' — Ends' : ' 截止'}`,
      })
    }
  }

  return cal
}

const files = collectJsonFiles(EVENTS_DIR)
const sourceIdsByLength = files.map(file => basename(file, '.json')).sort((a, b) => b.length - a.length)
let processedSources = 0
let totalEvents = 0
let totalTeamCalendars = 0
let skippedSources = 0

for (const file of files) {
  const fallbackId = basename(file, '.json')
  let source
  try {
    source = JSON.parse(readFileSync(file, 'utf8'))
    if (ONLY_SOURCE_ID && source.id !== ONLY_SOURCE_ID) continue
    if (source.hidden === true) {
      console.log(`• ${source.id} disabled; no calendar generated`)
      continue
    }

    // Validate all seasons before replacing either the league or team feeds.
    const teams = TEAM_CALENDAR_SOURCE_IDS.has(source.id) ? collectTeams(source.events ?? [], source.team_catalog ?? []) : []
    const bwf = buildBwfSubscriptions(source)
    const calendarEvents = eventsForCalendar(source)
    totalEvents += calendarEvents.length
    writeSourceCalendars(source, calendarEvents)

    for (const scope of bwf.scopes) {
      const scoped = { ...source, name: scope.name, name_en: scope.name_en, description: scope.name, description_en: scope.name_en, events: bwf.events.filter(event => event.scopeSourceIds.includes(scope.id)) }
      const events = eventsForCalendar(scoped)
      for (const lang of ['zh', 'en']) {
        const name = lang === 'en' ? scope.name_en : scope.name
        writeCalendar(source, `${scope.id}${lang === 'en' ? '-en' : ''}.ics`, createCalendar(scoped, events, { lang, productId: scope.id, name, calendarName: name, url: `https://my-koyomi.com/sources/${source.id}` }))
      }
    }

    for (const team of teams) {
      const teamEvents = calendarEvents.filter(event => eventIncludesTeam(event, team.id))

      const teamSourceId = `${source.id}-${team.id}`
      const teamNameZh = `${team.name}赛程`
      const teamNameEn = `${team.nameEn} Schedule`

      // 中文球队日历
      const teamCalZh = createCalendar(source, teamEvents, {
        name: teamNameZh,
        calendarName: teamNameZh,
        description: `${team.name}在${source.name}中的比赛日程，自动同步更新。`,
        productId: teamSourceId,
        url: `https://koyomi.cast/sources/${source.id}`,
        summaryForEvent: event => teamEventSummary(event, team, false),
      })
      writeCalendar(source, `${teamSourceId}.ics`, teamCalZh)

      // 英文球队日历
      if (source.name_en) {
        const teamCalEn = createCalendar(source, teamEvents, {
          name: teamNameEn,
          calendarName: teamNameEn,
          description: `${team.nameEn} schedule in ${source.name_en}, auto-synced.`,
          productId: teamSourceId,
          url: `https://koyomi.cast/sources/${source.id}`,
          summaryForEvent: event => teamEventSummary(event, team, true),
          lang: 'en',
        })
        writeCalendar(source, `${teamSourceId}-en.ics`, teamCalEn)
      }

      totalTeamCalendars++
    }

    const teamLabel = teams.length > 0 ? `, ${teams.length} team calendars` : ''
    const enLabel = source.name_en ? ' (+en)' : ''
    console.log(`✓ ${source.id}.ics${enLabel} (${calendarEvents.length}/${source.events?.length ?? 0} events${teamLabel})`)
    processedSources++
  } catch (err) {
    skippedSources++
    keepExistingIcalForSource(source?.id ?? fallbackId)
    console.error(`✗ skip ${source?.id ?? fallbackId}: ${err.message}`)
  }
}

pruneStaleIcalFiles()

console.log(`\n✓ Generated ${processedSources} source calendars, ${totalTeamCalendars} team calendars, ${totalEvents} events total`)
if (skippedSources > 0) process.exitCode = 1
if (skippedSources > 0) {
  console.error(`⚠ skipped ${skippedSources} source(s); previous .ics files were kept`)
}
