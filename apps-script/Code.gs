/**
 * KYSPC 「당신을 위한 복음 G4U」 — Google Sheets + Apps Script 웹앱
 *
 * 시트
 *  - Bookings : Id | Date | TimeSlot | Name | Phone | Baptized | Pin | CreatedAt
 *  - Settings : key | value   (admin_pin, max_per_slot, slots, min_days_ahead, start_date, notify_email)
 *
 * API (GET · POST 모두 지원, GET 에 callback=함수명 을 주면 JSONP)
 *  - ?api=list                       → 공개 시간대 현황 (Date·TimeSlot·count·full 만. Phone·Baptized 는 절대 넣지 않는다)
 *  - ?api=admin_list&pin=<admin_pin>       → 전체 예약 (Id·Date·TimeSlot·Name·Phone·Baptized·CreatedAt)
 *  - ?api=book&Date=..&TimeSlot=..&Name=..&Phone=..&Baptized=네|아니오&Pin=0000
 *                                    → 예약 추가. Settings 의 max_per_slot(기본 1, 0 이면 무제한) 초과 시 거절
 *  - ?api=cancel&id=..&pin=..        → 취소 (예약의 Pin 또는 관리자 PIN(admin_pin))
 *
 * 날짜는 주일(일요일)만 받는다. YYYY-MM-DD.
 * 시간대는 09:30 / 10:30 / 11:30 (Settings 의 slots 로 바꿀 수 있다).
 * 예약은 Settings 의 start_date(첫 예약 주일, 기본 2027-01-03) 이후이면서
 * min_days_ahead(기본 7일 = 1주) 뒤의 주일만 받는다.
 * 새 예약이 들어오거나 예약이 취소되면 Settings.notify_email 로 알림 메일을 보낸다
 * (메일 실패는 예약·취소에 영향을 주지 않는다).
 */

var TZ = 'America/New_York';
var BOOKINGS_SHEET = 'Bookings';
var SETTINGS_SHEET = 'Settings';
var BOOKING_HEADERS = ['Id', 'Date', 'TimeSlot', 'Name', 'Phone', 'Baptized', 'Pin', 'CreatedAt'];
var SETTINGS_HEADERS = ['key', 'value'];
var DEFAULT_SLOTS = ['09:30', '10:30', '11:30'];
var SUNDAY_COUNT = 8;               // 공개 목록에 보여 주는 주일 수
var DEFAULT_ADMIN_PIN = 'ADMIN_PIN_HERE';
var DEFAULT_BOOKING_PIN = '0000';
var DEFAULT_MAX_PER_SLOT = '1';     // '0' 이면 시간대당 인원 제한 없음
var DEFAULT_MIN_DAYS_AHEAD = '7';   // 오늘로부터 최소 이만큼(일) 뒤 주일부터 예약 가능 (7 = 1주)
var DEFAULT_START_DATE = '2027-01-03'; // 가장 이른 예약 주일(YYYY-MM-DD)
var DEFAULT_NOTIFY_EMAIL = 'NOTIFY_EMAIL_HERE'; // 새 예약 알림을 받을 주소(비우면 메일 안 보냄)

/* ─────────────────────────  웹앱 진입점  ───────────────────────── */

function doGet(e) {
  return respond_(e, true);
}

function doPost(e) {
  return respond_(e, false);
}

function respond_(e, isGet) {
  var params = {};
  var p = (e && e.parameter) ? e.parameter : {};
  for (var k in p) {
    if (p[k] !== '' && p[k] !== null && p[k] !== undefined) params[k] = p[k];
  }
  if (!isGet && e && e.postData && e.postData.contents) {
    var body = null;
    try { body = JSON.parse(e.postData.contents); } catch (err) { body = null; }
    if (body && typeof body === 'object') {
      for (var b in body) params[b] = body[b];
    }
  }

  var out;
  try {
    out = route_(params);
  } catch (err) {
    out = { ok: false, error: '서버 오류: ' + errText_(err) };
  }

  var json = JSON.stringify(out);
  var cb = String(params.callback || '').trim();
  if (cb && /^[A-Za-z_$][A-Za-z0-9_$.]*$/.test(cb)) {
    return ContentService.createTextOutput(cb + '(' + json + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(json)
    .setMimeType(ContentService.MimeType.JSON);
}

function route_(params) {
  var api = String(params.api || params.action || 'list').trim().toLowerCase();
  if (!api || api === 'list') return list_(params);
  if (api === 'admin_list' || api === 'adminlist') return adminList_(params);
  if (api === 'book') return book_(params);
  if (api === 'cancel') return cancel_(params);
  return { ok: false, error: '알 수 없는 요청입니다: ' + api };
}

/* ─────────────────────────  공개 목록  ───────────────────────── */

/** 시간대별 자리 현황. 개인정보(Phone·Baptized·Pin·Name)는 넣지 않는다. */
function list_(params) {
  var conf = readConfig_();
  var rows = readBookings_(getBookingsSheet_());
  var sundays = upcomingSundays_(SUNDAY_COUNT, conf);

  var counts = {};
  for (var i = 0; i < rows.length; i++) {
    counts[rows[i].date + '|' + rows[i].timeSlot] = (counts[rows[i].date + '|' + rows[i].timeSlot] || 0) + 1;
  }

  var availability = [];
  for (var s = 0; s < sundays.length; s++) {
    for (var t = 0; t < conf.slots.length; t++) {
      var count = counts[sundays[s] + '|' + conf.slots[t]] || 0;
      availability.push({
        Date: sundays[s],
        TimeSlot: conf.slots[t],
        count: count,
        remaining: conf.maxPerSlot > 0 ? Math.max(0, conf.maxPerSlot - count) : null,
        full: conf.maxPerSlot > 0 ? count >= conf.maxPerSlot : false
      });
    }
  }

  return {
    ok: true,
    today: localToday_(),
    slots: conf.slots,
    sundays: sundays,
    maxPerSlot: conf.maxPerSlot,
    unlimited: conf.maxPerSlot <= 0,
    minDaysAhead: conf.minDaysAhead,
    startDate: conf.startDate,
    firstBookable: sundays.length ? sundays[0] : nextSundayOnOrAfter_(earliestBookable_(conf)),
    availability: availability,
    serverTime: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm')
  };
}

/* ─────────────────────────  관리자 목록  ───────────────────────── */

function adminList_(params) {
  var conf = readConfig_();
  var pin = normPin_(params.pin, false);
  if (!pin || pin !== conf.adminPin) {
    return { ok: false, error: '관리자 PIN이 맞지 않습니다.' };
  }

  var rows = readBookings_(getBookingsSheet_());
  var out = [];
  for (var i = 0; i < rows.length; i++) {
    out.push({
      Id: rows[i].id,
      Date: rows[i].date,
      TimeSlot: rows[i].timeSlot,
      Name: rows[i].name,
      Phone: rows[i].phone,
      Baptized: rows[i].baptized,
      CreatedAt: rows[i].createdAt
    });
  }
  out.sort(compareRows_);

  return { ok: true, count: out.length, maxPerSlot: conf.maxPerSlot, bookings: out };
}

/* ─────────────────────────  예약  ───────────────────────── */

function book_(params) {
  var date = normDate_(firstParam_(params, ['Date', 'date']));
  var timeSlot = normTime_(firstParam_(params, ['TimeSlot', 'timeSlot', 'slot']));
  var name = String(firstParam_(params, ['Name', 'name', 'groupName']) || '').trim();
  var phone = String(firstParam_(params, ['Phone', 'phone']) || '').trim();
  var baptized = String(firstParam_(params, ['Baptized', 'baptized']) || '').trim();
  var pin = normPin_(firstParam_(params, ['Pin', 'pin']), true);

  var conf = readConfig_();

  if (!date) return { ok: false, error: '날짜를 선택해 주세요.' };
  if (!isSunday_(date)) return { ok: false, error: '주일(일요일) 날짜만 예약할 수 있습니다.' };
  if (date < localToday_()) return { ok: false, error: '지난 날짜는 예약할 수 없습니다.' };
  if (conf.startDate && date < conf.startDate) {
    return { ok: false, error: '예약은 ' + koreanDate_(conf.startDate) + ' 주일부터 시작합니다.' };
  }
  var earliest = earliestBookable_(conf);
  if (date < earliest) {
    return {
      ok: false,
      error: '최소 ' + conf.minDaysAhead + '일(' + aheadLabel_(conf.minDaysAhead) + ') 전에 예약해야 합니다. 가장 가까운 주일은 ' +
        koreanDate_(nextSundayOnOrAfter_(earliest)) + '입니다.'
    };
  }
  if (conf.slots.indexOf(timeSlot) < 0) return { ok: false, error: '시간대를 선택해 주세요.' };
  if (!name) return { ok: false, error: '이름을 입력해 주세요.' };
  if (name.length > 60) name = name.substring(0, 60);
  if (!phone) return { ok: false, error: '전화번호를 입력해 주세요.' };
  if (phone.length > 30) phone = phone.substring(0, 30);
  if (baptized !== '네' && baptized !== '아니오') return { ok: false, error: '세례 여부를 선택해 주세요.' };
  if (pin === false) return { ok: false, error: '취소용 비밀번호는 숫자 4자리로 입력해 주세요.' };
  if (!pin) pin = DEFAULT_BOOKING_PIN;

  var lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(10000)) {
      return { ok: false, error: '예약 요청이 몰리고 있습니다. 잠시 후 다시 시도해 주세요.' };
    }
  } catch (err) {
    return { ok: false, error: '잠시 후 다시 시도해 주세요.' };
  }

  try {
    var sheet = getBookingsSheet_();
    var rows = readBookings_(sheet);

    var same = 0;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].date === date && rows[i].timeSlot === timeSlot) same++;
    }
    if (conf.maxPerSlot > 0 && same >= conf.maxPerSlot) {
      return { ok: false, error: '이미 예약이 끝난 시간대입니다. 다른 시간을 선택해 주세요.' };
    }

    var id = 'g4u_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
    var createdAt = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
    // appendRow 는 '0000' 을 숫자 0 으로 바꿔 버려서 setValues 로 쓴다(Pin 열은 텍스트 서식).
    var nextRow = sheet.getLastRow() + 1;
    sheet.getRange(nextRow, 7).setNumberFormat('@');
    sheet.getRange(nextRow, 1, 1, BOOKING_HEADERS.length)
      .setValues([[id, date, timeSlot, name, phone, baptized, pin, createdAt]]);

    // 예약은 이미 저장됐다. 알림 메일이 실패해도 예약은 그대로 둔다.
    notifyNewBooking_(conf, {
      id: id, date: date, timeSlot: timeSlot, name: name,
      phone: phone, baptized: baptized, createdAt: createdAt
    });

    return {
      ok: true,
      id: id,
      booking: {
        Id: id,
        Date: date,
        TimeSlot: timeSlot,
        Name: name,
        Baptized: baptized
      }
    };
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

/* ─────────────────────────  예약 알림 메일  ───────────────────────── */

/** 새 예약을 Settings.notify_email 로 알린다. 어떤 오류가 나도 예약 자체는 건드리지 않는다. */
function notifyNewBooking_(conf, b) {
  var to = String(conf && conf.notifyEmail || '').trim();
  if (!to) return false;
  try {
    var subject = '[당신을 위한 복음 G4U] 새 예약 - ' + b.name + ' (' + b.date + ' ' + b.timeSlot + ')';
    var body = [
      '새 예약이 접수되었습니다.',
      '',
      '날짜: ' + koreanDate_(b.date) + ' (주일)',
      '시간: ' + b.timeSlot,
      '이름: ' + b.name,
      '전화번호: ' + b.phone,
      '세례 여부: ' + b.baptized,
      '예약번호: ' + b.id,
      '접수 시각: ' + b.createdAt
    ].join('\n');
    MailApp.sendEmail(to, subject, body);
    console.log('알림 메일 발송: ' + to + ' / ' + b.id);
    return true;
  } catch (err) {
    console.log('알림 메일 실패: ' + errText_(err));
    return false;
  }
}

/* ─────────────────────────  취소 알림 메일  ───────────────────────── */

/** 취소된 예약을 Settings.notify_email 로 알린다. 어떤 오류가 나도 취소 자체는 건드리지 않는다. */
function notifyCancellation_(conf, b) {
  var to = String(conf && conf.notifyEmail || '').trim();
  if (!to) return false;
  try {
    var when = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
    var subject = '[당신을 위한 복음 G4U] 예약 취소 - ' + b.name + ' (' + b.date + ' ' + b.timeSlot + ')';
    var body = [
      '예약이 취소되었습니다.',
      '',
      '날짜: ' + koreanDate_(b.date) + ' (주일)',
      '시간: ' + b.timeSlot,
      '이름: ' + b.name,
      '전화번호: ' + b.phone,
      '세례 여부: ' + b.baptized,
      '예약번호: ' + b.id,
      '취소 구분: ' + (b.admin ? '관리자 취소' : '신청자 취소'),
      '취소 시각: ' + when
    ].join('\n');
    MailApp.sendEmail(to, subject, body);
    console.log('취소 알림 메일 발송: ' + to + ' / ' + b.id + ' / ' + (b.admin ? 'admin' : 'user'));
    return true;
  } catch (err) {
    console.log('취소 알림 메일 실패: ' + errText_(err));
    return false;
  }
}

/* ─────────────────────────  취소  ───────────────────────── */

function cancel_(params) {
  var id = String(firstParam_(params, ['id', 'Id']) || '').trim();
  var pin = normPin_(firstParam_(params, ['pin', 'Pin']), false);
  if (!id) return { ok: false, error: '취소할 예약을 찾을 수 없습니다.' };

  var lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(10000)) {
      return { ok: false, error: '요청이 몰리고 있습니다. 잠시 후 다시 시도해 주세요.' };
    }
  } catch (err) {
    return { ok: false, error: '잠시 후 다시 시도해 주세요.' };
  }

  try {
    var sheet = getBookingsSheet_();
    var rows = readBookings_(sheet);
    var target = null;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].id === id) { target = rows[i]; break; }
    }
    if (!target) return { ok: false, error: '이미 취소되었거나 없는 예약입니다.' };

    var conf = readConfig_();
    var isAdmin = (pin && pin === conf.adminPin);
    if (!isAdmin && pin !== target.pin) {
      return { ok: false, error: '비밀번호가 맞지 않습니다.' };
    }

    sheet.deleteRow(target.rowIndex);

    // 취소는 이미 반영됐다. 알림 메일이 실패해도 취소는 그대로 둔다.
    notifyCancellation_(conf, {
      id: target.id, date: target.date, timeSlot: target.timeSlot, name: target.name,
      phone: target.phone, baptized: target.baptized, admin: isAdmin
    });

    return { ok: true, id: id, name: target.name, admin: isAdmin };
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

/* ─────────────────────────  시트  ───────────────────────── */

function getSs_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('스프레드시트에 연결된 스크립트가 아닙니다.');
  return ss;
}

function getOrCreateSheet_(ss, name, headers, first) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    var all = ss.getSheets();
    var blank = null;
    for (var i = 0; i < all.length; i++) {
      var s = all[i];
      if (s.getName() === 'Sheet1' && s.getLastRow() === 0 && s.getLastColumn() <= 1) { blank = s; break; }
    }
    if (first && blank) {
      blank.setName(name);
      sheet = blank;
    } else {
      sheet = ss.insertSheet(name);
    }
  }

  if (headers && headers.length) {
    var same = true;
    if (sheet.getLastRow() === 0) {
      same = false;
    } else {
      var cur = sheet.getRange(1, 1, 1, headers.length).getValues()[0];
      for (var j = 0; j < headers.length; j++) {
        if (String(cur[j] || '').trim() !== headers[j]) { same = false; break; }
      }
    }
    if (!same) sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    if (sheet.getFrozenRows() < 1) sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  }
  return sheet;
}

function getBookingsSheet_() {
  var ss = getSs_();
  var sheet = getOrCreateSheet_(ss, BOOKINGS_SHEET, BOOKING_HEADERS, true);
  // Pin 열은 항상 텍스트(0000 이 0 으로 바뀌지 않게)
  var maxRows = sheet.getMaxRows();
  if (maxRows > 1) {
    sheet.getRange(2, 7, maxRows - 1, 1).setNumberFormat('@');
  }
  sheet.setColumnWidth(1, 120);
  sheet.setColumnWidth(2, 100);
  sheet.setColumnWidth(3, 90);
  sheet.setColumnWidth(4, 140);
  sheet.setColumnWidth(5, 130);
  sheet.setColumnWidth(6, 90);
  sheet.setColumnWidth(8, 140);
  return sheet;
}

function readBookings_(sheet) {
  var out = [];
  var last = sheet.getLastRow();
  if (last < 2) return out;
  var values = sheet.getRange(2, 1, last - 1, BOOKING_HEADERS.length).getValues();
  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    var id = String(row[0] || '').trim();
    if (!id) continue;
    out.push({
      rowIndex: i + 2,
      id: id,
      date: normDate_(row[1]),
      timeSlot: normTime_(row[2]),
      name: String(row[3] || '').trim(),
      phone: String(row[4] || '').trim(),
      baptized: String(row[5] || '').trim(),
      pin: normPin_(row[6], false) || DEFAULT_BOOKING_PIN,
      createdAt: (row[7] instanceof Date)
        ? Utilities.formatDate(row[7], TZ, 'yyyy-MM-dd HH:mm')
        : String(row[7] || '').trim()
    });
  }
  return out;
}

/* ─────────────────────────  Settings  ───────────────────────── */

function readConfig_() {
  var ss = getSs_();
  var sheet = getOrCreateSheet_(ss, SETTINGS_SHEET, SETTINGS_HEADERS, false);
  var map = {};
  var last = sheet.getLastRow();
  if (last > 1) {
    var rows = sheet.getRange(2, 1, last - 1, 2).getValues();
    for (var i = 0; i < rows.length; i++) {
      var key = String(rows[i][0] || '').trim();
      if (!key) continue;
      map[key] = rows[i][1];
    }
  }

  var changed = false;

  var adminPin = normPin_(map['admin_pin'], false);
  if (!adminPin) { adminPin = DEFAULT_ADMIN_PIN; setSetting_(sheet, 'admin_pin', adminPin); changed = true; }

  var maxRaw = String(map['max_per_slot'] === undefined || map['max_per_slot'] === null ? '' : map['max_per_slot']).trim();
  var maxPerSlot;
  if (!maxRaw) {
    maxPerSlot = parseInt(DEFAULT_MAX_PER_SLOT, 10);
    setSetting_(sheet, 'max_per_slot', DEFAULT_MAX_PER_SLOT);
    changed = true;
  } else if (/^(unlimited|무제한|무한)$/i.test(maxRaw)) {
    maxPerSlot = 0;
  } else {
    maxPerSlot = parseInt(maxRaw, 10);
    if (isNaN(maxPerSlot) || maxPerSlot < 0) { maxPerSlot = parseInt(DEFAULT_MAX_PER_SLOT, 10); setSetting_(sheet, 'max_per_slot', DEFAULT_MAX_PER_SLOT); changed = true; }
  }

  var slots = splitList_(map['slots']);
  if (!slots.length) {
    slots = DEFAULT_SLOTS.slice();
    setSetting_(sheet, 'slots', slots.join(','));
    changed = true;
  }

  var minRaw = String(map['min_days_ahead'] === undefined || map['min_days_ahead'] === null ? '' : map['min_days_ahead']).trim();
  var minDaysAhead;
  if (!minRaw) {
    minDaysAhead = parseInt(DEFAULT_MIN_DAYS_AHEAD, 10);
    setSetting_(sheet, 'min_days_ahead', DEFAULT_MIN_DAYS_AHEAD);
    changed = true;
  } else {
    minDaysAhead = parseInt(minRaw, 10);
    if (isNaN(minDaysAhead) || minDaysAhead < 0) {
      minDaysAhead = parseInt(DEFAULT_MIN_DAYS_AHEAD, 10);
      setSetting_(sheet, 'min_days_ahead', DEFAULT_MIN_DAYS_AHEAD);
      changed = true;
    }
  }

  var startDate = normDate_(map['start_date']);
  if (!startDate) {
    startDate = DEFAULT_START_DATE;
    setSetting_(sheet, 'start_date', DEFAULT_START_DATE);
    changed = true;
  }

  var notifyEmail = String(map['notify_email'] === undefined || map['notify_email'] === null ? '' : map['notify_email']).trim();
  if (!notifyEmail) {
    notifyEmail = DEFAULT_NOTIFY_EMAIL;
    setSetting_(sheet, 'notify_email', DEFAULT_NOTIFY_EMAIL);
    changed = true;
  }

  return {
    adminPin: adminPin,
    maxPerSlot: maxPerSlot,
    slots: slots,
    minDaysAhead: minDaysAhead,
    startDate: startDate,
    notifyEmail: notifyEmail,
    changed: changed
  };
}

function setSetting_(sheet, key, value) {
  var last = sheet.getLastRow();
  if (last > 1) {
    var rows = sheet.getRange(2, 1, last - 1, 1).getValues();
    for (var i = 0; i < rows.length; i++) {
      if (String(rows[i][0] || '').trim() === key) {
        sheet.getRange(i + 2, 2).setValue(value);
        return;
      }
    }
  }
  sheet.appendRow([key, value]);
}

/* ─────────────────────────  값 다듬기  ───────────────────────── */

function firstParam_(params, names) {
  for (var i = 0; i < names.length; i++) {
    var v = params[names[i]];
    if (v !== undefined && v !== null && String(v).trim() !== '') return v;
  }
  return '';
}

function splitList_(value) {
  return String(value || '')
    .split(',')
    .map(function (s) { return String(s).trim(); })
    .filter(function (s) { return !!s; });
}

function normDate_(value) {
  if (value instanceof Date) return Utilities.formatDate(value, TZ, 'yyyy-MM-dd');
  var s = String(value || '').trim();
  if (!s) return '';
  var m = s.match(/(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
  if (!m) return '';
  return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
}

/** '9:30' · '0930' · '오전 9:30' → '09:30' */
function normTime_(value) {
  if (value instanceof Date) return Utilities.formatDate(value, TZ, 'HH:mm');
  var s = String(value || '').trim().replace(/^오전\s*/, '').replace(/^오후\s*/, '');
  if (!s) return '';
  var m = s.match(/(\d{1,2})\s*[:.]\s*(\d{2})/);
  if (m) return ('0' + m[1]).slice(-2) + ':' + m[2];
  var n = s.match(/^(\d{3,4})$/);
  if (n) {
    var t = ('0000' + n[1]).slice(-4);
    return t.substring(0, 2) + ':' + t.substring(2);
  }
  return s;
}

/** pin 은 항상 4자리 문자열. strict=true 이면 4자리가 아닐 때 false. */
function normPin_(value, strict) {
  if (value === null || value === undefined || value === '') return '';
  var s = String(value).trim().replace(/^'/, '');
  if (s === '0') s = '0000';
  if (!/^\d+$/.test(s)) return strict ? false : '';
  if (!strict) {
    if (s.length > 6) return s.substring(0, 6);
    if (s.length < 4) return ('0000' + s).slice(-4);
    return s;
  }
  if (s.length === 4) return s;
  if (s.length < 4) return ('0000' + s).slice(-4);
  return false;
}

/* ─────────────────────────  날짜(주일) 계산  ───────────────────────── */

function localToday_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
}

function ymdParts_(s) {
  var m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return { y: parseInt(m[1], 10), m: parseInt(m[2], 10), d: parseInt(m[3], 10) };
}

function fmtUtc_(d) {
  return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2);
}

function isSunday_(dateStr) {
  var p = ymdParts_(dateStr);
  if (!p) return false;
  return new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay() === 0;
}

/** 예약 가능한 첫 날짜부터 n개의 주일 */
function upcomingSundays_(n, conf) {
  conf = conf || readConfig_();
  var out = [];
  var first = nextSundayOnOrAfter_(earliestBookable_(conf));
  var p = ymdParts_(first);
  if (!p) return out;
  var d = new Date(Date.UTC(p.y, p.m - 1, p.d));
  for (var i = 0; i < n; i++) {
    out.push(fmtUtc_(d));
    d.setUTCDate(d.getUTCDate() + 7);
  }
  return out;
}

/** 오늘(America/New_York) + min_days_ahead 와 start_date 중 더 늦은 날짜 */
function earliestBookable_(conf) {
  conf = conf || readConfig_();
  var p = ymdParts_(localToday_());
  if (!p) return conf.startDate || '';
  var d = new Date(Date.UTC(p.y, p.m - 1, p.d));
  d.setUTCDate(d.getUTCDate() + Math.max(0, conf.minDaysAhead || 0));
  var byDays = fmtUtc_(d);
  return (conf.startDate && conf.startDate > byDays) ? conf.startDate : byDays;
}

/** 그 날짜(같은 날 포함) 이후 첫 주일 */
function nextSundayOnOrAfter_(dateStr) {
  var p = ymdParts_(dateStr);
  if (!p) return '';
  var d = new Date(Date.UTC(p.y, p.m - 1, p.d));
  d.setUTCDate(d.getUTCDate() + ((7 - d.getUTCDay()) % 7));
  return fmtUtc_(d);
}

/** '2027-01-03' → '2027년 1월 3일' */
function koreanDate_(dateStr) {
  var p = ymdParts_(dateStr);
  if (!p) return String(dateStr || '');
  return p.y + '년 ' + p.m + '월 ' + p.d + '일';
}

/** 1 → '1일', 7 → '1주', 14 → '2주' */
function aheadLabel_(days) {
  var n = parseInt(days, 10);
  if (isNaN(n) || n <= 0) return '';
  return (n % 7 === 0) ? (n / 7) + '주' : n + '일';
}

function compareRows_(a, b) {
  var ka = a.Date + ' ' + a.TimeSlot + ' ' + a.CreatedAt;
  var kb = b.Date + ' ' + b.TimeSlot + ' ' + b.CreatedAt;
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

function errText_(err) {
  if (!err) return '알 수 없는 오류';
  return String(err.message || err);
}

/* ─────────────────────────  관리용  ───────────────────────── */

/** 에디터에서 직접 실행: 탭·헤더·기본 설정을 만들고 요약을 로그에 남긴다. */
function setup() {
  var conf = readConfig_();
  var sheet = getBookingsSheet_();
  var ss = getSs_();
  var info = {
    spreadsheet: ss.getUrl(),
    spreadsheetId: ss.getId(),
    slots: conf.slots,
    adminPin: conf.adminPin,
    maxPerSlot: conf.maxPerSlot,
    minDaysAhead: conf.minDaysAhead,
    startDate: conf.startDate,
    notifyEmail: conf.notifyEmail,
    sundays: upcomingSundays_(SUNDAY_COUNT, conf),
    bookings: readBookings_(sheet).length
  };
  Logger.log(JSON.stringify(info, null, 2));
  return info;
}

/** 예약 전체를 지운다(테스트 정리용). */
function clearBookings() {
  var sheet = getBookingsSheet_();
  var last = sheet.getLastRow();
  if (last > 1) sheet.deleteRows(2, last - 1);
  return { ok: true };
}
