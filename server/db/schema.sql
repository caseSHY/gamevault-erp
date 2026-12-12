-- GameVault 数据库结构（generation 1，schema_meta.version = '1'）
-- 约定：金额 INTEGER 分；时间 INTEGER epoch 毫秒；主键 TEXT；主数据 status 默认 ACTIVE；
-- created_at / updated_at 由 repo 写入，不使用 SQL 默认值。
-- 幂等：全部使用 CREATE ... IF NOT EXISTS，可重复执行。

CREATE TABLE IF NOT EXISTS store(id TEXT PRIMARY KEY CHECK(id='default'), name TEXT NOT NULL, address TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
      open_time TEXT NOT NULL DEFAULT '10:00', close_time TEXT NOT NULL DEFAULT '23:00',
      timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
      room_fee_enabled INTEGER NOT NULL DEFAULT 1 CHECK(room_fee_enabled IN (0,1)),
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS room(id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE,
     room_type TEXT NOT NULL CHECK(room_type IN ('HALL','PRIVATE_2','PRIVATE_4','VIP')),
     capacity INTEGER NOT NULL DEFAULT 1 CHECK(capacity BETWEEN 1 AND 20),
     hourly_price_cents INTEGER NOT NULL DEFAULT 0 CHECK(hourly_price_cents>=0),
     status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','MAINTENANCE','RETIRED')),
     sort_no INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '',
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS service(id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE,
        console_type TEXT NOT NULL CHECK(console_type IN ('PS5','PS5_PRO','XBOX_SERIES','SWITCH')),
        play_mode TEXT NOT NULL CHECK(play_mode IN ('DISC','DIGITAL','BOTH')),
        hourly_price_cents INTEGER NOT NULL CHECK(hourly_price_cents>=0),
        extra_controller_price_cents INTEGER NOT NULL DEFAULT 0 CHECK(extra_controller_price_cents>=0),
        included_controllers INTEGER NOT NULL DEFAULT 1 CHECK(included_controllers BETWEEN 0 AND 8),
        billing_policy TEXT NOT NULL DEFAULT 'ROUND_HALF_THEN_HOUR'
          CHECK(billing_policy IN ('ROUND_HALF_THEN_HOUR','ROUND_UP_HOUR','EXACT_MINUTE')),
        min_bill_minutes INTEGER NOT NULL DEFAULT 60 CHECK(min_bill_minutes BETWEEN 0 AND 1440),
        status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','RETIRED')),
        sort_no INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS product(id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL CHECK(category IN ('DRINK','SNACK','OTHER')),
        price_cents INTEGER NOT NULL CHECK(price_cents>=0),
        cost_cents INTEGER NOT NULL DEFAULT 0 CHECK(cost_cents>=0),
        stock_qty INTEGER NOT NULL DEFAULT 0 CHECK(stock_qty>=0),
        unit TEXT NOT NULL DEFAULT '瓶',
        status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','RETIRED')),
        sort_no INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS game(id TEXT PRIMARY KEY, title TEXT NOT NULL, platform TEXT NOT NULL
       CHECK(platform IN ('PS5','XBOX_SERIES','SWITCH')),
     publisher TEXT NOT NULL DEFAULT '',
     status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','RETIRED')),
     note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
     UNIQUE(title, platform));

CREATE TABLE IF NOT EXISTS game_stock(id TEXT PRIMARY KEY, game_id TEXT NOT NULL REFERENCES game(id) ON DELETE RESTRICT,
           edition TEXT NOT NULL CHECK(edition IN ('PHYSICAL','DIGITAL')),
           total_qty INTEGER NOT NULL DEFAULT 0 CHECK(total_qty>=0),
           in_use_qty INTEGER NOT NULL DEFAULT 0 CHECK(in_use_qty>=0 AND in_use_qty<=total_qty),
           cost_cents INTEGER NOT NULL DEFAULT 0 CHECK(cost_cents>=0),
           amortize_months INTEGER NOT NULL DEFAULT 24 CHECK(amortize_months BETWEEN 1 AND 120),
           list_price_cents INTEGER NOT NULL DEFAULT 0 CHECK(list_price_cents>=0),
           acquired_at TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
           created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(game_id, edition));

CREATE TABLE IF NOT EXISTS stock_movement(id TEXT PRIMARY KEY, game_id TEXT NOT NULL REFERENCES game(id) ON DELETE RESTRICT,
               edition TEXT NOT NULL CHECK(edition IN ('PHYSICAL','DIGITAL')),
               field TEXT NOT NULL CHECK(field IN ('total','in_use')),
               delta INTEGER NOT NULL, qty_after INTEGER NOT NULL CHECK(qty_after>=0),
               reason TEXT NOT NULL CHECK(reason IN ('PURCHASE','ADJUST','SESSION_OPEN','SESSION_CLOSE')),
               ref_type TEXT NOT NULL DEFAULT '', ref_id TEXT NOT NULL DEFAULT '',
               note TEXT NOT NULL DEFAULT '', actor TEXT NOT NULL DEFAULT '',
               created_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS console(id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, model TEXT NOT NULL DEFAULT 'PS5',
        room_id TEXT NOT NULL REFERENCES room(id) ON DELETE RESTRICT,
        status TEXT NOT NULL DEFAULT 'AVAILABLE'
          CHECK(status IN ('AVAILABLE','IN_USE','MAINTENANCE','RETIRED')),
        purchase_price_cents INTEGER NOT NULL DEFAULT 0 CHECK(purchase_price_cents>=0),
        purchase_date TEXT NOT NULL DEFAULT '',
        depreciation_months INTEGER NOT NULL DEFAULT 36 CHECK(depreciation_months BETWEEN 1 AND 120),
        residual_cents INTEGER NOT NULL DEFAULT 0 CHECK(residual_cents>=0),
        note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS game_account(id TEXT PRIMARY KEY, platform TEXT NOT NULL
             CHECK(platform IN ('PS5','XBOX_SERIES','SWITCH')),
             account_email TEXT NOT NULL DEFAULT '', display_name TEXT NOT NULL DEFAULT '',
             region TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'ACTIVE'
               CHECK(status IN ('ACTIVE','DISABLED')),
             note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS account_game(id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES game_account(id) ON DELETE RESTRICT,
             game_id TEXT NOT NULL REFERENCES game(id) ON DELETE RESTRICT,
             license_type TEXT NOT NULL DEFAULT 'PURCHASE' CHECK(license_type IN ('PURCHASE','PS_PLUS','TRIAL')),
             status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','EXPIRED')),
             acquired_at TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
             created_at INTEGER NOT NULL, UNIQUE(account_id, game_id));

CREATE TABLE IF NOT EXISTS console_account(id TEXT PRIMARY KEY, console_id TEXT NOT NULL REFERENCES console(id) ON DELETE RESTRICT,
                account_id TEXT NOT NULL REFERENCES game_account(id) ON DELETE RESTRICT,
                since INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
                note TEXT NOT NULL DEFAULT '');
CREATE UNIQUE INDEX IF NOT EXISTS ux_console_account_active ON console_account(console_id) WHERE active=1;
CREATE UNIQUE INDEX IF NOT EXISTS ux_account_console_active ON console_account(account_id) WHERE active=1;

CREATE TABLE IF NOT EXISTS member(id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE,
       level TEXT NOT NULL DEFAULT 'NORMAL' CHECK(level IN ('NORMAL','SILVER','GOLD','VIP')),
       discount_permille INTEGER NOT NULL DEFAULT 1000 CHECK(discount_permille BETWEEN 0 AND 1000),
       balance_cents INTEGER NOT NULL DEFAULT 0 CHECK(balance_cents>=0),
       total_recharge_cents INTEGER NOT NULL DEFAULT 0 CHECK(total_recharge_cents>=0),
       total_spent_cents INTEGER NOT NULL DEFAULT 0 CHECK(total_spent_cents>=0),
       status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','DISABLED')),
       note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS member_txn(id TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES member(id) ON DELETE RESTRICT,
           kind TEXT NOT NULL CHECK(kind IN ('RECHARGE','CONSUME','REFUND','ADJUST')),
           amount_cents INTEGER NOT NULL CHECK(amount_cents>=0),
           balance_after_cents INTEGER NOT NULL CHECK(balance_after_cents>=0),
           order_id TEXT REFERENCES orders(id) ON DELETE RESTRICT,
           note TEXT NOT NULL DEFAULT '', actor TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY, order_no TEXT NOT NULL UNIQUE,
       room_id TEXT NOT NULL REFERENCES room(id) ON DELETE RESTRICT,
       member_id TEXT REFERENCES member(id) ON DELETE RESTRICT,
       customer_name TEXT NOT NULL DEFAULT '', customer_phone TEXT NOT NULL DEFAULT '',
       adult_confirmed INTEGER NOT NULL DEFAULT 0 CHECK(adult_confirmed IN (0,1)),
       status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','SETTLED','CANCELLED')),
       opened_at INTEGER NOT NULL, closed_at INTEGER,
       business_date TEXT NOT NULL, subtotal_cents INTEGER NOT NULL DEFAULT 0 CHECK(subtotal_cents>=0),
       discount_cents INTEGER NOT NULL DEFAULT 0 CHECK(discount_cents>=0),
       total_cents INTEGER NOT NULL DEFAULT 0 CHECK(total_cents>=0),
       paid_cents INTEGER NOT NULL DEFAULT 0 CHECK(paid_cents>=0),
       payment_method TEXT CHECK(payment_method IN ('CASH','WECHAT','ALIPAY','STORED_VALUE','OTHER')),
       operator TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
       created_at INTEGER NOT NULL, settled_at INTEGER);

CREATE TABLE IF NOT EXISTS order_lines(id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
            seq INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('SERVICE','ROOM','PRODUCT')),
            service_id TEXT REFERENCES service(id) ON DELETE RESTRICT,
            room_id TEXT REFERENCES room(id) ON DELETE RESTRICT,
            console_id TEXT REFERENCES console(id) ON DELETE RESTRICT,
            game_id TEXT REFERENCES game(id) ON DELETE RESTRICT,
            edition TEXT CHECK(edition IN ('PHYSICAL','DIGITAL')),
            product_id TEXT REFERENCES product(id) ON DELETE RESTRICT,
            start_at INTEGER, end_at INTEGER,
            duration_minutes INTEGER NOT NULL DEFAULT 0 CHECK(duration_minutes>=0),
            billed_minutes INTEGER NOT NULL DEFAULT 0 CHECK(billed_minutes>=0),
            hourly_price_cents INTEGER NOT NULL DEFAULT 0 CHECK(hourly_price_cents>=0),
            controller_count INTEGER NOT NULL DEFAULT 0 CHECK(controller_count BETWEEN 0 AND 8),
            controller_hourly_cents INTEGER NOT NULL DEFAULT 0 CHECK(controller_hourly_cents>=0),
            quantity INTEGER NOT NULL DEFAULT 1 CHECK(quantity>0),
            unit_price_cents INTEGER NOT NULL DEFAULT 0 CHECK(unit_price_cents>=0),
            unit_cost_cents INTEGER NOT NULL DEFAULT 0 CHECK(unit_cost_cents>=0),
            amount_cents INTEGER NOT NULL DEFAULT 0 CHECK(amount_cents>=0),
            status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','CLOSED','CANCELLED')),
            note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS expense(id TEXT PRIMARY KEY, expense_date TEXT NOT NULL,
        category TEXT NOT NULL CHECK(category IN ('RENT','SALARY','UTILITY','MARKETING','MAINTENANCE','OTHER')),
        amount_cents INTEGER NOT NULL CHECK(amount_cents>0), note TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS shift(id TEXT PRIMARY KEY, operator TEXT NOT NULL, opened_at INTEGER NOT NULL, closed_at INTEGER,
      opening_cash_cents INTEGER NOT NULL DEFAULT 0 CHECK(opening_cash_cents>=0),
      expected_cash_cents INTEGER NOT NULL DEFAULT 0, counted_cash_cents INTEGER,
      difference_cents INTEGER, status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','CLOSED')),
      note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS ux_shift_open ON shift(status) WHERE status='OPEN';

CREATE TABLE IF NOT EXISTS audit_log(id TEXT PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL DEFAULT '',
          action TEXT NOT NULL, entity TEXT NOT NULL, entity_id TEXT NOT NULL DEFAULT '',
          detail_json TEXT NOT NULL DEFAULT '{}', note TEXT NOT NULL DEFAULT '');

CREATE TABLE IF NOT EXISTS schema_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE INDEX IF NOT EXISTS ix_orders_date_status ON orders(business_date, status);
CREATE INDEX IF NOT EXISTS ix_order_lines_order ON order_lines(order_id);
CREATE INDEX IF NOT EXISTS ix_order_lines_status ON order_lines(status);
CREATE INDEX IF NOT EXISTS ix_stock_movement_game ON stock_movement(game_id, edition);
CREATE INDEX IF NOT EXISTS ix_member_txn_member ON member_txn(member_id);
CREATE INDEX IF NOT EXISTS ix_audit_at ON audit_log(at);
