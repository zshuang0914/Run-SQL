import fs from "node:fs/promises";
import path from "node:path";
import mysql from "mysql2/promise";
import "dotenv/config";

const targetSchemas = ["ads", "dws", "dwb", "dwd", "dim", "ods"];
const rebuildConfirmed = process.argv.includes("--yes");
const allowProductionRebuild = process.argv.includes("--allow-production");
const allowRemoteRebuild = process.argv.includes("--allow-remote");
const starrocksHost = process.env.STARROCKS_HOST ?? "localhost";
const dataDir = process.env.NL2SQL_DATA_DIR ?? path.join(process.cwd(), "server", "data");
const catalogPath = path.join(dataDir, "catalog.json");
const asOfDate = process.env.DEMO_AS_OF_DATE ?? todayInTimeZone("Asia/Shanghai");
const demoDays = Number(process.env.DEMO_DAYS ?? 60);
const startDate = process.env.DEMO_START_DATE ?? addDays(asOfDate, -(demoDays - 1));

if (!rebuildConfirmed) {
  console.error("Refusing to rebuild without --yes because this drops demo warehouse schemas: ads,dws,dwb,dwd,dim,ods.");
  process.exit(2);
}

if (process.env.NODE_ENV === "production" && !allowProductionRebuild) {
  console.error("Refusing to rebuild demo warehouse schemas in NODE_ENV=production without --allow-production.");
  process.exit(2);
}

if (!["localhost", "127.0.0.1", "::1"].includes(starrocksHost) && !allowRemoteRebuild) {
  console.error(`Refusing to rebuild demo warehouse schemas on non-local StarRocks host ${starrocksHost} without --allow-remote.`);
  process.exit(2);
}

const connection = await mysql.createConnection({
  host: starrocksHost,
  port: Number(process.env.STARROCKS_PORT ?? 9030),
  user: process.env.STARROCKS_USER ?? "root",
  password: process.env.STARROCKS_PASSWORD ?? "",
  charset: "utf8mb4",
  connectTimeout: 5000,
  supportBigNumbers: true,
  decimalNumbers: true,
  dateStrings: true,
  multipleStatements: false
});

try {
  await rebuildWarehouse();
} finally {
  await connection.end();
}

async function rebuildWarehouse() {
  console.log("Dropping demo warehouse schemas:", targetSchemas.join(", "));
  for (const schema of targetSchemas) {
    await connection.query(`DROP DATABASE IF EXISTS \`${schema}\``);
  }
  for (const schema of [...targetSchemas].reverse()) {
    await connection.query(`CREATE DATABASE \`${schema}\``);
  }

  await createTables();
  const odsRows = buildOdsRows();
  await loadOdsRows(odsRows);
  await runEtlSql();
  await refreshCatalogFile();
  await refreshRunningApiCatalog();
  await printSummary();
}

function tableOptions(keyColumns, hashColumn) {
  return [
    "ENGINE=OLAP",
    `DUPLICATE KEY(${keyColumns.map((column) => `\`${column}\``).join(", ")})`,
    `DISTRIBUTED BY HASH(\`${hashColumn}\`) BUCKETS 4`,
    'PROPERTIES ("replication_num" = "1")'
  ].join("\n");
}

async function createTables() {
  const ddl = [
    `CREATE TABLE ods.ods_user_info (
      user_id BIGINT COMMENT '源系统用户ID',
      user_name VARCHAR(64) COMMENT '用户昵称',
      gender VARCHAR(8) COMMENT '性别',
      birthday DATE COMMENT '生日',
      register_time DATETIME COMMENT '注册时间',
      register_channel VARCHAR(32) COMMENT '注册渠道',
      province VARCHAR(32) COMMENT '省份',
      city VARCHAR(32) COMMENT '城市',
      user_level VARCHAR(16) COMMENT '会员等级',
      is_member TINYINT COMMENT '是否会员',
      raw_status VARCHAR(16) COMMENT '源系统状态',
      etl_time DATETIME COMMENT '入湖时间'
    ) ${tableOptions(["user_id"], "user_id")}`,
    `CREATE TABLE ods.ods_product_info (
      product_id BIGINT COMMENT '商品ID',
      sku_id BIGINT COMMENT 'SKU ID',
      product_name VARCHAR(128) COMMENT '商品名称',
      category_l1 VARCHAR(32) COMMENT '一级品类',
      category_l2 VARCHAR(32) COMMENT '二级品类',
      brand_name VARCHAR(64) COMMENT '品牌',
      supplier_name VARCHAR(64) COMMENT '供应商',
      listed_time DATETIME COMMENT '上架时间',
      base_price DECIMAL(12,2) COMMENT '标价',
      raw_status VARCHAR(16) COMMENT '源系统状态',
      etl_time DATETIME COMMENT '入湖时间'
    ) ${tableOptions(["product_id"], "product_id")}`,
    `CREATE TABLE ods.ods_order_info (
      order_id BIGINT COMMENT '订单ID',
      user_id BIGINT COMMENT '用户ID',
      order_time DATETIME COMMENT '下单时间',
      channel_name VARCHAR(32) COMMENT '下单渠道',
      province VARCHAR(32) COMMENT '收货省份',
      city VARCHAR(32) COMMENT '收货城市',
      order_status VARCHAR(16) COMMENT '订单状态',
      order_amount DECIMAL(12,2) COMMENT '商品原始金额',
      discount_amount DECIMAL(12,2) COMMENT '订单优惠金额',
      shipping_fee DECIMAL(12,2) COMMENT '运费',
      actual_amount DECIMAL(12,2) COMMENT '订单实付金额',
      source_app VARCHAR(32) COMMENT '来源端',
      etl_time DATETIME COMMENT '入湖时间'
    ) ${tableOptions(["order_id"], "order_id")}`,
    `CREATE TABLE ods.ods_order_detail (
      order_detail_id BIGINT COMMENT '订单明细ID',
      order_id BIGINT COMMENT '订单ID',
      product_id BIGINT COMMENT '商品ID',
      sku_id BIGINT COMMENT 'SKU ID',
      quantity BIGINT COMMENT '购买件数',
      unit_price DECIMAL(12,2) COMMENT '成交单价',
      original_amount DECIMAL(12,2) COMMENT '明细原始金额',
      discount_amount DECIMAL(12,2) COMMENT '明细优惠金额',
      actual_amount DECIMAL(12,2) COMMENT '明细实付金额',
      etl_time DATETIME COMMENT '入湖时间'
    ) ${tableOptions(["order_detail_id"], "order_detail_id")}`,
    `CREATE TABLE ods.ods_order_payment (
      payment_id BIGINT COMMENT '支付流水ID',
      order_id BIGINT COMMENT '订单ID',
      payment_time DATETIME COMMENT '支付时间',
      pay_channel VARCHAR(32) COMMENT '支付渠道',
      pay_amount DECIMAL(12,2) COMMENT '支付金额',
      pay_status VARCHAR(16) COMMENT '支付状态',
      transaction_no VARCHAR(64) COMMENT '三方交易号',
      etl_time DATETIME COMMENT '入湖时间'
    ) ${tableOptions(["payment_id"], "payment_id")}`,
    `CREATE TABLE ods.ods_order_refund (
      refund_id BIGINT COMMENT '退款单ID',
      order_id BIGINT COMMENT '订单ID',
      order_detail_id BIGINT COMMENT '订单明细ID',
      refund_time DATETIME COMMENT '退款时间',
      refund_amount DECIMAL(12,2) COMMENT '退款金额',
      refund_reason VARCHAR(64) COMMENT '退款原因',
      refund_status VARCHAR(16) COMMENT '退款状态',
      etl_time DATETIME COMMENT '入湖时间'
    ) ${tableOptions(["refund_id"], "refund_id")}`,
    `CREATE TABLE ods.ods_user_behavior_log (
      log_id BIGINT COMMENT '行为日志ID',
      user_id BIGINT COMMENT '用户ID',
      event_time DATETIME COMMENT '事件时间',
      event_type VARCHAR(32) COMMENT '事件类型',
      product_id BIGINT COMMENT '商品ID',
      channel_name VARCHAR(32) COMMENT '访问渠道',
      session_id VARCHAR(64) COMMENT '会话ID',
      device VARCHAR(32) COMMENT '设备类型',
      etl_time DATETIME COMMENT '入湖时间'
    ) ${tableOptions(["log_id"], "log_id")}`,
    `CREATE TABLE ods.ods_marketing_spend (
      spend_id BIGINT COMMENT '投放记录ID',
      stat_date DATE COMMENT '投放日期',
      channel_name VARCHAR(32) COMMENT '投放渠道',
      campaign_name VARCHAR(64) COMMENT '活动名称',
      spend_amount DECIMAL(12,2) COMMENT '投放花费',
      impressions BIGINT COMMENT '曝光次数',
      clicks BIGINT COMMENT '点击次数',
      etl_time DATETIME COMMENT '入湖时间'
    ) ${tableOptions(["spend_id"], "spend_id")}`,
    `CREATE TABLE ods.ods_product_inventory (
      inventory_id BIGINT COMMENT '库存快照ID',
      product_id BIGINT COMMENT '商品ID',
      warehouse_id BIGINT COMMENT '仓库ID',
      stat_date DATE COMMENT '库存日期',
      stock_qty BIGINT COMMENT '库存数量',
      locked_qty BIGINT COMMENT '锁定库存',
      etl_time DATETIME COMMENT '入湖时间'
    ) ${tableOptions(["inventory_id"], "inventory_id")}`,

    `CREATE TABLE dim.dim_date (
      stat_date DATE COMMENT '日期',
      year_no BIGINT COMMENT '年份',
      month_no BIGINT COMMENT '月份',
      day_no BIGINT COMMENT '日期序号',
      week_no BIGINT COMMENT '周序号',
      is_weekend TINYINT COMMENT '是否周末'
    ) ${tableOptions(["stat_date"], "stat_date")}`,
    `CREATE TABLE dim.dim_user (
      user_id BIGINT COMMENT '用户ID',
      user_name VARCHAR(64) COMMENT '用户昵称',
      gender VARCHAR(8) COMMENT '性别',
      birthday DATE COMMENT '生日',
      age_group VARCHAR(16) COMMENT '年龄段',
      register_date DATE COMMENT '注册日期',
      register_channel VARCHAR(32) COMMENT '注册渠道',
      province VARCHAR(32) COMMENT '省份',
      city VARCHAR(32) COMMENT '城市',
      user_level VARCHAR(16) COMMENT '会员等级',
      is_member TINYINT COMMENT '是否会员'
    ) ${tableOptions(["user_id"], "user_id")}`,
    `CREATE TABLE dim.dim_product (
      product_id BIGINT COMMENT '商品ID',
      sku_id BIGINT COMMENT 'SKU ID',
      product_name VARCHAR(128) COMMENT '商品名称',
      category_l1 VARCHAR(32) COMMENT '一级品类',
      category_l2 VARCHAR(32) COMMENT '二级品类',
      brand_name VARCHAR(64) COMMENT '品牌',
      supplier_name VARCHAR(64) COMMENT '供应商',
      listed_date DATE COMMENT '上架日期',
      base_price DECIMAL(12,2) COMMENT '标价'
    ) ${tableOptions(["product_id"], "product_id")}`,
    `CREATE TABLE dim.dim_channel (
      channel_name VARCHAR(32) COMMENT '渠道名称',
      channel_type VARCHAR(16) COMMENT '渠道类型'
    ) ${tableOptions(["channel_name"], "channel_name")}`,

    `CREATE TABLE dwd.dwd_order_fact (
      order_id BIGINT COMMENT '订单ID',
      user_id BIGINT COMMENT '用户ID',
      order_time DATETIME COMMENT '下单时间',
      stat_date DATE COMMENT '下单日期',
      channel_name VARCHAR(32) COMMENT '下单渠道',
      province VARCHAR(32) COMMENT '省份',
      city VARCHAR(32) COMMENT '城市',
      order_status VARCHAR(16) COMMENT '清洗后订单状态',
      order_amount DECIMAL(12,2) COMMENT '订单原始金额',
      discount_amount DECIMAL(12,2) COMMENT '订单优惠金额',
      shipping_fee DECIMAL(12,2) COMMENT '运费',
      actual_amount DECIMAL(12,2) COMMENT '订单实付金额',
      paid_amount DECIMAL(12,2) COMMENT '成功支付金额',
      refund_amount DECIMAL(12,2) COMMENT '成功退款金额',
      is_paid TINYINT COMMENT '是否支付成功',
      is_refunded TINYINT COMMENT '是否发生成功退款',
      etl_time DATETIME COMMENT '加工时间'
    ) ${tableOptions(["order_id"], "order_id")}`,
    `CREATE TABLE dwd.dwd_order_detail_fact (
      order_detail_id BIGINT COMMENT '订单明细ID',
      order_id BIGINT COMMENT '订单ID',
      user_id BIGINT COMMENT '用户ID',
      order_time DATETIME COMMENT '下单时间',
      stat_date DATE COMMENT '下单日期',
      channel_name VARCHAR(32) COMMENT '下单渠道',
      order_status VARCHAR(16) COMMENT '订单状态',
      product_id BIGINT COMMENT '商品ID',
      sku_id BIGINT COMMENT 'SKU ID',
      product_name VARCHAR(128) COMMENT '商品名称',
      category_l1 VARCHAR(32) COMMENT '一级品类',
      category_l2 VARCHAR(32) COMMENT '二级品类',
      brand_name VARCHAR(64) COMMENT '品牌',
      quantity BIGINT COMMENT '购买件数',
      unit_price DECIMAL(12,2) COMMENT '成交单价',
      original_amount DECIMAL(12,2) COMMENT '明细原始金额',
      discount_amount DECIMAL(12,2) COMMENT '明细优惠金额',
      actual_amount DECIMAL(12,2) COMMENT '明细实付金额',
      refund_amount DECIMAL(12,2) COMMENT '明细成功退款金额',
      etl_time DATETIME COMMENT '加工时间'
    ) ${tableOptions(["order_detail_id"], "order_detail_id")}`,
    `CREATE TABLE dwd.dwd_payment_fact (
      payment_id BIGINT COMMENT '支付流水ID',
      order_id BIGINT COMMENT '订单ID',
      payment_time DATETIME COMMENT '支付时间',
      stat_date DATE COMMENT '支付日期',
      pay_channel VARCHAR(32) COMMENT '支付渠道',
      pay_amount DECIMAL(12,2) COMMENT '支付金额',
      pay_status VARCHAR(16) COMMENT '支付状态',
      etl_time DATETIME COMMENT '加工时间'
    ) ${tableOptions(["payment_id"], "payment_id")}`,
    `CREATE TABLE dwd.dwd_refund_fact (
      refund_id BIGINT COMMENT '退款单ID',
      order_id BIGINT COMMENT '订单ID',
      order_detail_id BIGINT COMMENT '订单明细ID',
      refund_time DATETIME COMMENT '退款时间',
      stat_date DATE COMMENT '退款日期',
      refund_amount DECIMAL(12,2) COMMENT '退款金额',
      refund_reason VARCHAR(64) COMMENT '退款原因',
      refund_status VARCHAR(16) COMMENT '退款状态',
      etl_time DATETIME COMMENT '加工时间'
    ) ${tableOptions(["refund_id"], "refund_id")}`,
    `CREATE TABLE dwd.dwd_behavior_fact (
      log_id BIGINT COMMENT '行为日志ID',
      user_id BIGINT COMMENT '用户ID',
      event_time DATETIME COMMENT '事件时间',
      stat_date DATE COMMENT '事件日期',
      event_type VARCHAR(32) COMMENT '事件类型',
      product_id BIGINT COMMENT '商品ID',
      category_l1 VARCHAR(32) COMMENT '一级品类',
      brand_name VARCHAR(64) COMMENT '品牌',
      channel_name VARCHAR(32) COMMENT '访问渠道',
      session_id VARCHAR(64) COMMENT '会话ID',
      device VARCHAR(32) COMMENT '设备类型',
      etl_time DATETIME COMMENT '加工时间'
    ) ${tableOptions(["log_id"], "log_id")}`,
    `CREATE TABLE dwd.dwd_inventory_fact (
      inventory_id BIGINT COMMENT '库存快照ID',
      product_id BIGINT COMMENT '商品ID',
      category_l1 VARCHAR(32) COMMENT '一级品类',
      brand_name VARCHAR(64) COMMENT '品牌',
      warehouse_id BIGINT COMMENT '仓库ID',
      stat_date DATE COMMENT '库存日期',
      stock_qty BIGINT COMMENT '库存数量',
      locked_qty BIGINT COMMENT '锁定库存',
      etl_time DATETIME COMMENT '加工时间'
    ) ${tableOptions(["inventory_id"], "inventory_id")}`,

    `CREATE TABLE dwb.dwb_order_wide (
      order_id BIGINT COMMENT '订单ID',
      user_id BIGINT COMMENT '用户ID',
      user_level VARCHAR(16) COMMENT '会员等级',
      register_channel VARCHAR(32) COMMENT '注册渠道',
      order_time DATETIME COMMENT '下单时间',
      stat_date DATE COMMENT '下单日期',
      channel_name VARCHAR(32) COMMENT '下单渠道',
      province VARCHAR(32) COMMENT '省份',
      city VARCHAR(32) COMMENT '城市',
      item_count BIGINT COMMENT '商品明细数',
      item_qty BIGINT COMMENT '购买件数',
      primary_category_l1 VARCHAR(32) COMMENT '主品类',
      order_amount DECIMAL(12,2) COMMENT '订单原始金额',
      actual_amount DECIMAL(12,2) COMMENT '订单实付金额',
      refund_amount DECIMAL(12,2) COMMENT '退款金额',
      is_paid TINYINT COMMENT '是否支付',
      is_refunded TINYINT COMMENT '是否退款'
    ) ${tableOptions(["order_id"], "order_id")}`,
    `CREATE TABLE dwb.dwb_product_wide (
      product_id BIGINT COMMENT '商品ID',
      product_name VARCHAR(128) COMMENT '商品名称',
      category_l1 VARCHAR(32) COMMENT '一级品类',
      category_l2 VARCHAR(32) COMMENT '二级品类',
      brand_name VARCHAR(64) COMMENT '品牌',
      listed_date DATE COMMENT '上架日期',
      order_count BIGINT COMMENT '下单订单数',
      buyer_count BIGINT COMMENT '购买用户数',
      item_qty BIGINT COMMENT '销售件数',
      order_amount DECIMAL(12,2) COMMENT '销售额',
      refund_amount DECIMAL(12,2) COMMENT '退款金额',
      view_count BIGINT COMMENT '浏览次数',
      cart_count BIGINT COMMENT '加购次数',
      stock_qty BIGINT COMMENT '最新库存'
    ) ${tableOptions(["product_id"], "product_id")}`,
    `CREATE TABLE dwb.dwb_user_wide (
      user_id BIGINT COMMENT '用户ID',
      user_name VARCHAR(64) COMMENT '用户昵称',
      register_channel VARCHAR(32) COMMENT '注册渠道',
      user_level VARCHAR(16) COMMENT '会员等级',
      province VARCHAR(32) COMMENT '省份',
      city VARCHAR(32) COMMENT '城市',
      first_order_date DATE COMMENT '首单日期',
      last_order_date DATE COMMENT '末单日期',
      lifetime_orders BIGINT COMMENT '累计订单数',
      lifetime_gmv DECIMAL(12,2) COMMENT '累计GMV',
      refund_amount DECIMAL(12,2) COMMENT '累计退款金额',
      view_count BIGINT COMMENT '浏览次数',
      cart_count BIGINT COMMENT '加购次数',
      active_days BIGINT COMMENT '活跃天数',
      value_segment VARCHAR(16) COMMENT '用户价值分层'
    ) ${tableOptions(["user_id"], "user_id")}`,

    `CREATE TABLE dws.dws_order_daily (
      stat_date DATE COMMENT '统计日期',
      channel_name VARCHAR(32) COMMENT '下单渠道',
      order_count BIGINT COMMENT '下单订单数',
      paid_order_count BIGINT COMMENT '支付订单数',
      buyer_count BIGINT COMMENT '购买用户数',
      order_amount DECIMAL(12,2) COMMENT '订单原始金额',
      actual_amount DECIMAL(12,2) COMMENT '实付GMV',
      refund_amount DECIMAL(12,2) COMMENT '退款金额'
    ) ${tableOptions(["stat_date", "channel_name"], "stat_date")}`,
    `CREATE TABLE dws.dws_order_category_daily (
      stat_date DATE COMMENT '统计日期',
      category_l1 VARCHAR(32) COMMENT '一级品类',
      category_l2 VARCHAR(32) COMMENT '二级品类',
      order_count BIGINT COMMENT '下单订单数',
      buyer_count BIGINT COMMENT '购买用户数',
      item_qty BIGINT COMMENT '销售件数',
      order_amount DECIMAL(12,2) COMMENT '订单金额',
      actual_amount DECIMAL(12,2) COMMENT '实付GMV',
      refund_amount DECIMAL(12,2) COMMENT '退款金额'
    ) ${tableOptions(["stat_date", "category_l1", "category_l2"], "stat_date")}`,
    `CREATE TABLE dws.dws_product_daily (
      stat_date DATE COMMENT '统计日期',
      product_id BIGINT COMMENT '商品ID',
      product_name VARCHAR(128) COMMENT '商品名称',
      category_l1 VARCHAR(32) COMMENT '一级品类',
      brand_name VARCHAR(64) COMMENT '品牌',
      order_count BIGINT COMMENT '下单订单数',
      buyer_count BIGINT COMMENT '购买用户数',
      item_qty BIGINT COMMENT '销售件数',
      order_amount DECIMAL(12,2) COMMENT '销售额',
      view_count BIGINT COMMENT '浏览次数',
      cart_count BIGINT COMMENT '加购次数'
    ) ${tableOptions(["stat_date", "product_id"], "stat_date")}`,
    `CREATE TABLE dws.dws_user_channel_daily (
      stat_date DATE COMMENT '统计日期',
      register_channel VARCHAR(32) COMMENT '注册渠道',
      new_user_count BIGINT COMMENT '新增用户数',
      active_user_count BIGINT COMMENT '活跃用户数',
      buyer_count BIGINT COMMENT '购买用户数',
      order_amount DECIMAL(12,2) COMMENT 'GMV'
    ) ${tableOptions(["stat_date", "register_channel"], "stat_date")}`,
    `CREATE TABLE dws.dws_inventory_daily (
      stat_date DATE COMMENT '统计日期',
      category_l1 VARCHAR(32) COMMENT '一级品类',
      stock_qty BIGINT COMMENT '库存数量',
      locked_qty BIGINT COMMENT '锁定库存'
    ) ${tableOptions(["stat_date", "category_l1"], "stat_date")}`,
    `CREATE TABLE dws.dws_marketing_daily (
      stat_date DATE COMMENT '统计日期',
      channel_name VARCHAR(32) COMMENT '投放渠道',
      campaign_name VARCHAR(64) COMMENT '活动名称',
      spend_amount DECIMAL(12,2) COMMENT '投放花费',
      impressions BIGINT COMMENT '曝光次数',
      clicks BIGINT COMMENT '点击次数',
      order_amount DECIMAL(12,2) COMMENT '渠道GMV',
      buyer_count BIGINT COMMENT '购买用户数'
    ) ${tableOptions(["stat_date", "channel_name", "campaign_name"], "stat_date")}`,
    `CREATE TABLE dws.dws_user_daily (
      stat_date DATE COMMENT '统计日期',
      active_user_count BIGINT COMMENT '活跃用户数',
      buyer_count BIGINT COMMENT '购买用户数',
      order_count BIGINT COMMENT '订单数',
      order_amount DECIMAL(12,2) COMMENT 'GMV'
    ) ${tableOptions(["stat_date"], "stat_date")}`,

    `CREATE TABLE ads.ads_dashboard_overview (
      stat_date DATE COMMENT '统计日期',
      gmv DECIMAL(12,2) COMMENT 'GMV',
      paid_orders BIGINT COMMENT '支付订单数',
      buyers BIGINT COMMENT '购买用户数',
      active_users BIGINT COMMENT '活跃用户数',
      refund_amount DECIMAL(12,2) COMMENT '退款金额',
      marketing_spend DECIMAL(12,2) COMMENT '营销花费',
      roi DECIMAL(12,4) COMMENT '投放ROI'
    ) ${tableOptions(["stat_date"], "stat_date")}`,
    `CREATE TABLE ads.ads_category_analysis (
      category_l1 VARCHAR(32) COMMENT '一级品类',
      category_l2 VARCHAR(32) COMMENT '二级品类',
      order_count BIGINT COMMENT '订单数',
      item_qty BIGINT COMMENT '销售件数',
      order_amount DECIMAL(12,2) COMMENT 'GMV',
      refund_amount DECIMAL(12,2) COMMENT '退款金额',
      refund_rate DECIMAL(12,4) COMMENT '退款率'
    ) ${tableOptions(["category_l1", "category_l2"], "category_l1")}`,
    `CREATE TABLE ads.ads_product_topn (
      stat_date DATE COMMENT '统计日期',
      rank_no BIGINT COMMENT '排名',
      product_id BIGINT COMMENT '商品ID',
      product_name VARCHAR(128) COMMENT '商品名称',
      category_l1 VARCHAR(32) COMMENT '一级品类',
      brand_name VARCHAR(64) COMMENT '品牌',
      order_amount DECIMAL(12,2) COMMENT 'GMV',
      item_qty BIGINT COMMENT '销售件数',
      view_count BIGINT COMMENT '浏览次数'
    ) ${tableOptions(["stat_date", "rank_no"], "stat_date")}`,
    `CREATE TABLE ads.ads_user_value_segment (
      value_segment VARCHAR(16) COMMENT '用户价值分层',
      user_count BIGINT COMMENT '用户数',
      order_count BIGINT COMMENT '订单数',
      gmv DECIMAL(12,2) COMMENT 'GMV',
      avg_customer_value DECIMAL(12,2) COMMENT '人均价值'
    ) ${tableOptions(["value_segment"], "value_segment")}`,
    `CREATE TABLE ads.ads_marketing_roi (
      stat_date DATE COMMENT '统计日期',
      channel_name VARCHAR(32) COMMENT '投放渠道',
      spend_amount DECIMAL(12,2) COMMENT '投放花费',
      impressions BIGINT COMMENT '曝光',
      clicks BIGINT COMMENT '点击',
      order_amount DECIMAL(12,2) COMMENT 'GMV',
      roi DECIMAL(12,4) COMMENT 'ROI'
    ) ${tableOptions(["stat_date", "channel_name"], "stat_date")}`
  ];

  for (const statement of ddl) {
    await connection.query(statement);
  }
  console.log(`Created ${ddl.length} warehouse tables.`);
}

function buildOdsRows() {
  const rng = createRng(Number(asOfDate.replaceAll("-", "")) || 20260526);
  const dates = enumerateDates(startDate, asOfDate);
  const provinceCity = [
    ["上海", "上海"],
    ["北京", "北京"],
    ["广东", "广州"],
    ["广东", "深圳"],
    ["浙江", "杭州"],
    ["江苏", "南京"],
    ["四川", "成都"],
    ["湖北", "武汉"],
    ["陕西", "西安"],
    ["福建", "厦门"]
  ];
  const channels = ["APP", "小程序", "Web", "抖音", "京东", "天猫"];
  const payChannels = ["支付宝", "微信支付", "银行卡", "余额"];
  const devices = ["iOS", "Android", "Web", "MiniProgram"];
  const categories = [
    ["手机数码", "智能手机", ["星河", "青柠", "云米"]],
    ["手机数码", "耳机音频", ["听风", "声浪", "极客"]],
    ["家用电器", "厨房电器", ["北辰", "云米", "千居"]],
    ["家用电器", "生活电器", ["千居", "白塔", "松果"]],
    ["美妆个护", "面部护肤", ["花序", "鹿氧", "朵雾"]],
    ["美妆个护", "洗护清洁", ["朵雾", "清栀", "鹿氧"]],
    ["食品生鲜", "休闲零食", ["稻禾", "山野", "鲜记"]],
    ["食品生鲜", "乳品饮料", ["鲜记", "牧歌", "山野"]],
    ["运动户外", "跑步训练", ["越野者", "轻跃", "锋线"]],
    ["母婴玩具", "儿童玩具", ["童星", "小宇宙", "木木"]]
  ];

  const users = Array.from({ length: 1600 }, (_, index) => {
    const userId = 100001 + index;
    const [province, city] = choose(rng, provinceCity);
    const registerDate = addDays("2025-11-01", int(rng, 0, 205));
    return {
      user_id: userId,
      user_name: `用户${userId}`,
      gender: choose(rng, ["男", "女", "未知"]),
      birthday: `${int(rng, 1976, 2006)}-${pad(int(rng, 1, 12))}-${pad(int(rng, 1, 28))}`,
      register_time: `${registerDate} ${pad(int(rng, 0, 23))}:${pad(int(rng, 0, 59))}:${pad(int(rng, 0, 59))}`,
      register_channel: choose(rng, channels),
      province,
      city,
      user_level: weighted(rng, [["普通", 55], ["银卡", 25], ["金卡", 15], ["黑金", 5]]),
      is_member: rng() < 0.42 ? 1 : 0,
      raw_status: "ACTIVE",
      etl_time: `${asOfDate} 02:00:00`
    };
  });

  const products = Array.from({ length: 240 }, (_, index) => {
    const productId = 200001 + index;
    const [categoryL1, categoryL2, brands] = choose(rng, categories);
    const brand = choose(rng, brands);
    const listedDate = addDays("2025-08-01", int(rng, 0, 280));
    const basePrice = money(categoryL1 === "手机数码" ? int(rng, 399, 5999) : int(rng, 19, 999) + rng());
    return {
      product_id: productId,
      sku_id: 300001 + index,
      product_name: `${brand}${categoryL2}${index + 1}`,
      category_l1: categoryL1,
      category_l2: categoryL2,
      brand_name: brand,
      supplier_name: `${choose(rng, ["华东", "华南", "西南", "华北"])}供应商${(index % 12) + 1}`,
      listed_time: `${listedDate} 09:00:00`,
      base_price: basePrice,
      raw_status: "ON_SALE",
      etl_time: `${asOfDate} 02:00:00`
    };
  });

  const orderInfo = [];
  const orderDetail = [];
  const payment = [];
  const refund = [];
  const behavior = [];
  let orderId = 500001;
  let detailId = 700001;
  let paymentId = 800001;
  let refundId = 900001;
  let logId = 1000001;

  for (const date of dates) {
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    const seasonalBoost = ["05-01", "05-02", "05-20", "06-01", "06-18", "11-11", "12-12"].includes(date.slice(5))
      ? 80
      : 0;
    const orderCount =
      int(rng, weekday === 0 || weekday === 6 ? 220 : 160, weekday === 0 || weekday === 6 ? 340 : 260) +
      seasonalBoost;
    for (let index = 0; index < orderCount; index += 1) {
      const user = choose(rng, users);
      const [province, city] = rng() < 0.75 ? [user.province, user.city] : choose(rng, provinceCity);
      const channel = choose(rng, channels);
      const orderTime = `${date} ${pad(int(rng, 8, 23))}:${pad(int(rng, 0, 59))}:${pad(int(rng, 0, 59))}`;
      const status = weighted(rng, [["FINISHED", 58], ["SHIPPED", 18], ["PAID", 12], ["PENDING", 6], ["CANCELLED", 6]]);
      const detailCount = int(rng, 1, 4);
      const details = [];
      for (let detailIndex = 0; detailIndex < detailCount; detailIndex += 1) {
        const product = choose(rng, products);
        const quantity = int(rng, 1, product.category_l1 === "食品生鲜" ? 5 : 3);
        const unitPrice = money(product.base_price * (0.85 + rng() * 0.28));
        const originalAmount = money(unitPrice * quantity);
        const discountAmount = money(originalAmount * (rng() < 0.62 ? rng() * 0.16 : 0));
        const actualAmount = money(Math.max(0.01, originalAmount - discountAmount));
        details.push({
          order_detail_id: detailId,
          order_id: orderId,
          product_id: product.product_id,
          sku_id: product.sku_id,
          quantity,
          unit_price: unitPrice,
          original_amount: originalAmount,
          discount_amount: discountAmount,
          actual_amount: actualAmount,
          etl_time: `${date} 23:45:00`
        });
        behavior.push({
          log_id: logId,
          user_id: user.user_id,
          event_time: offsetSeconds(orderTime, -int(rng, 60, 1800)),
          event_type: "product_view",
          product_id: product.product_id,
          channel_name: channel,
          session_id: `S${user.user_id}${date.replaceAll("-", "")}${index}`,
          device: choose(rng, devices),
          etl_time: `${date} 23:50:00`
        });
        logId += 1;
        if (rng() < 0.55) {
          behavior.push({
            log_id: logId,
            user_id: user.user_id,
            event_time: offsetSeconds(orderTime, -int(rng, 30, 600)),
            event_type: "add_cart",
            product_id: product.product_id,
            channel_name: channel,
            session_id: `S${user.user_id}${date.replaceAll("-", "")}${index}`,
            device: choose(rng, devices),
            etl_time: `${date} 23:50:00`
          });
          logId += 1;
        }
        detailId += 1;
      }
      const orderAmount = money(details.reduce((sum, item) => sum + item.original_amount, 0));
      const discountAmount = money(details.reduce((sum, item) => sum + item.discount_amount, 0));
      const actualAmount = status === "CANCELLED" ? 0 : money(details.reduce((sum, item) => sum + item.actual_amount, 0));
      const shippingFee = actualAmount > 199 || status === "CANCELLED" ? 0 : choose(rng, [0, 6, 8, 10]);
      orderInfo.push({
        order_id: orderId,
        user_id: user.user_id,
        order_time: orderTime,
        channel_name: channel,
        province,
        city,
        order_status: status,
        order_amount: orderAmount,
        discount_amount: discountAmount,
        shipping_fee: shippingFee,
        actual_amount: actualAmount,
        source_app: channel === "Web" ? "PC_WEB" : "MOBILE",
        etl_time: `${date} 23:40:00`
      });
      orderDetail.push(...details.map((item) => (status === "CANCELLED" ? { ...item, actual_amount: 0 } : item)));
      if (!["PENDING", "CANCELLED"].includes(status)) {
        payment.push({
          payment_id: paymentId,
          order_id: orderId,
          payment_time: offsetSeconds(orderTime, int(rng, 20, 900)),
          pay_channel: choose(rng, payChannels),
          pay_amount: money(actualAmount + shippingFee),
          pay_status: "SUCCESS",
          transaction_no: `TX${paymentId}${int(rng, 1000, 9999)}`,
          etl_time: `${date} 23:42:00`
        });
        paymentId += 1;
        behavior.push({
          log_id: logId,
          user_id: user.user_id,
          event_time: orderTime,
          event_type: "purchase",
          product_id: details[0].product_id,
          channel_name: channel,
          session_id: `S${user.user_id}${date.replaceAll("-", "")}${index}`,
          device: choose(rng, devices),
          etl_time: `${date} 23:50:00`
        });
        logId += 1;
      }
      if (["FINISHED", "SHIPPED"].includes(status) && rng() < 0.08) {
        const refundedDetail = choose(rng, details);
        const refundAmount = money(refundedDetail.actual_amount * (0.35 + rng() * 0.65));
        refund.push({
          refund_id: refundId,
          order_id: orderId,
          order_detail_id: refundedDetail.order_detail_id,
          refund_time: offsetSeconds(orderTime, int(rng, 86400, 86400 * 5)),
          refund_amount: refundAmount,
          refund_reason: choose(rng, ["七天无理由", "质量问题", "发错货", "价格保护"]),
          refund_status: "SUCCESS",
          etl_time: `${date} 23:55:00`
        });
        refundId += 1;
      }
      orderId += 1;
    }

    const browseCount = int(rng, 900, 1600);
    for (let index = 0; index < browseCount; index += 1) {
      const user = choose(rng, users);
      const product = choose(rng, products);
      behavior.push({
        log_id: logId,
        user_id: user.user_id,
        event_time: `${date} ${pad(int(rng, 7, 23))}:${pad(int(rng, 0, 59))}:${pad(int(rng, 0, 59))}`,
        event_type: weighted(rng, [["product_view", 58], ["search", 17], ["add_cart", 13], ["favorite", 8], ["share", 4]]),
        product_id: product.product_id,
        channel_name: choose(rng, channels),
        session_id: `S${user.user_id}${date.replaceAll("-", "")}${int(rng, 10000, 99999)}`,
        device: choose(rng, devices),
        etl_time: `${date} 23:50:00`
      });
      logId += 1;
    }
  }

  const marketingSpend = [];
  let spendId = 1100001;
  for (const date of dates) {
    for (const channel of channels) {
      const spend = money(int(rng, 1800, 9000) * (["抖音", "天猫", "京东"].includes(channel) ? 1.4 : 1));
      const clicks = int(rng, 500, 4500);
      marketingSpend.push({
        spend_id: spendId,
        stat_date: date,
        channel_name: channel,
        campaign_name: choose(rng, ["春夏焕新", "会员日", "新品首发", "品类爆发", "直播专场"]),
        spend_amount: spend,
        impressions: clicks * int(rng, 8, 35),
        clicks,
        etl_time: `${date} 23:30:00`
      });
      spendId += 1;
    }
  }

  const inventory = [];
  let inventoryId = 1200001;
  for (const date of dates) {
    for (const product of products) {
      for (const warehouseId of [1, 2]) {
        const baseStock = product.category_l1 === "食品生鲜" ? int(rng, 80, 450) : int(rng, 40, 900);
        const dayOffset = dates.indexOf(date);
        const stockQty = Math.max(0, baseStock - dayOffset * int(rng, 0, 5) + int(rng, -20, 30));
        inventory.push({
          inventory_id: inventoryId,
          product_id: product.product_id,
          warehouse_id: warehouseId,
          stat_date: date,
          stock_qty: stockQty,
          locked_qty: int(rng, 0, Math.min(60, Math.max(1, stockQty))),
          etl_time: `${date} 23:20:00`
        });
        inventoryId += 1;
      }
    }
  }

  return {
    "ods.ods_user_info": users,
    "ods.ods_product_info": products,
    "ods.ods_order_info": orderInfo,
    "ods.ods_order_detail": orderDetail,
    "ods.ods_order_payment": payment,
    "ods.ods_order_refund": refund,
    "ods.ods_user_behavior_log": behavior,
    "ods.ods_marketing_spend": marketingSpend,
    "ods.ods_product_inventory": inventory
  };
}

async function loadOdsRows(rowsByTable) {
  for (const [table, rows] of Object.entries(rowsByTable)) {
    await insertRows(table, rows);
    console.log(`Loaded ${rows.length} rows into ${table}.`);
  }
}

async function insertRows(table, rows, batchSize = 500) {
  if (!rows.length) return;
  const columns = Object.keys(rows[0]);
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const batch = rows.slice(offset, offset + batchSize);
    const placeholders = batch.map(() => `(${columns.map(() => "?").join(", ")})`).join(", ");
    const values = batch.flatMap((row) => columns.map((column) => row[column]));
    await connection.query(`INSERT INTO ${table} (${columns.map((column) => `\`${column}\``).join(", ")}) VALUES ${placeholders}`, values);
  }
}

async function runEtlSql() {
  const statements = [
    `INSERT INTO dim.dim_date
     SELECT stat_date, YEAR(stat_date), MONTH(stat_date), DAY(stat_date), WEEKOFYEAR(stat_date),
            CASE WHEN DAYOFWEEK(stat_date) IN (1, 7) THEN 1 ELSE 0 END
     FROM (
       SELECT DATE(order_time) AS stat_date FROM ods.ods_order_info
       UNION SELECT stat_date FROM ods.ods_marketing_spend
       UNION SELECT stat_date FROM ods.ods_product_inventory
       UNION SELECT DATE(event_time) AS stat_date FROM ods.ods_user_behavior_log
     ) t`,
    `INSERT INTO dim.dim_user
     SELECT user_id, user_name, gender, birthday,
            CASE
              WHEN birthday >= '2000-01-01' THEN '00后'
              WHEN birthday >= '1990-01-01' THEN '90后'
              WHEN birthday >= '1980-01-01' THEN '80后'
              ELSE '成熟客群'
            END AS age_group,
            DATE(register_time), register_channel, province, city, user_level, is_member
     FROM ods.ods_user_info
     WHERE raw_status = 'ACTIVE'`,
    `INSERT INTO dim.dim_product
     SELECT product_id, sku_id, product_name, category_l1, category_l2, brand_name, supplier_name, DATE(listed_time), base_price
     FROM ods.ods_product_info
     WHERE raw_status = 'ON_SALE'`,
    `INSERT INTO dim.dim_channel
     SELECT channel_name,
            CASE WHEN channel_name IN ('抖音', '京东', '天猫') THEN '外部平台'
                 WHEN channel_name = 'Web' THEN '自有PC'
                 ELSE '自有移动端' END AS channel_type
     FROM (
       SELECT channel_name FROM ods.ods_order_info
       UNION SELECT channel_name FROM ods.ods_marketing_spend
       UNION SELECT channel_name FROM ods.ods_user_behavior_log
     ) t`,

    `INSERT INTO dwd.dwd_payment_fact
     SELECT payment_id, order_id, payment_time, DATE(payment_time), pay_channel, pay_amount, pay_status, NOW()
     FROM ods.ods_order_payment`,
    `INSERT INTO dwd.dwd_refund_fact
     SELECT refund_id, order_id, order_detail_id, refund_time, DATE(refund_time), refund_amount, refund_reason, refund_status, NOW()
     FROM ods.ods_order_refund`,
    `INSERT INTO dwd.dwd_order_fact
     SELECT o.order_id, o.user_id, o.order_time, DATE(o.order_time), o.channel_name, o.province, o.city,
            CASE WHEN o.order_status IN ('FINISHED', 'SHIPPED', 'PAID', 'PENDING', 'CANCELLED') THEN o.order_status ELSE 'UNKNOWN' END,
            o.order_amount, o.discount_amount, o.shipping_fee, o.actual_amount,
            IFNULL(p.paid_amount, 0), IFNULL(r.refund_amount, 0),
            CASE WHEN IFNULL(p.paid_amount, 0) > 0 THEN 1 ELSE 0 END,
            CASE WHEN IFNULL(r.refund_amount, 0) > 0 THEN 1 ELSE 0 END,
            NOW()
     FROM ods.ods_order_info o
     LEFT JOIN (
       SELECT order_id, SUM(pay_amount) AS paid_amount
       FROM ods.ods_order_payment
       WHERE pay_status = 'SUCCESS'
       GROUP BY order_id
     ) p ON o.order_id = p.order_id
     LEFT JOIN (
       SELECT order_id, SUM(refund_amount) AS refund_amount
       FROM ods.ods_order_refund
       WHERE refund_status = 'SUCCESS'
       GROUP BY order_id
     ) r ON o.order_id = r.order_id`,
    `INSERT INTO dwd.dwd_order_detail_fact
     SELECT d.order_detail_id, d.order_id, o.user_id, o.order_time, DATE(o.order_time), o.channel_name, o.order_status,
            d.product_id, d.sku_id, p.product_name, p.category_l1, p.category_l2, p.brand_name,
            d.quantity, d.unit_price, d.original_amount, d.discount_amount, d.actual_amount,
            IFNULL(r.refund_amount, 0), NOW()
     FROM ods.ods_order_detail d
     JOIN ods.ods_order_info o ON d.order_id = o.order_id
     JOIN dim.dim_product p ON d.product_id = p.product_id
     LEFT JOIN (
       SELECT order_detail_id, SUM(refund_amount) AS refund_amount
       FROM ods.ods_order_refund
       WHERE refund_status = 'SUCCESS'
       GROUP BY order_detail_id
     ) r ON d.order_detail_id = r.order_detail_id`,
    `INSERT INTO dwd.dwd_behavior_fact
     SELECT b.log_id, b.user_id, b.event_time, DATE(b.event_time), b.event_type, b.product_id,
            IFNULL(p.category_l1, '未知品类'), IFNULL(p.brand_name, '未知品牌'), b.channel_name, b.session_id, b.device, NOW()
     FROM ods.ods_user_behavior_log b
     LEFT JOIN dim.dim_product p ON b.product_id = p.product_id`,
    `INSERT INTO dwd.dwd_inventory_fact
     SELECT i.inventory_id, i.product_id, p.category_l1, p.brand_name, i.warehouse_id, i.stat_date, i.stock_qty, i.locked_qty, NOW()
     FROM ods.ods_product_inventory i
     JOIN dim.dim_product p ON i.product_id = p.product_id`,

    `INSERT INTO dwb.dwb_order_wide
     SELECT o.order_id, o.user_id, u.user_level, u.register_channel, o.order_time, o.stat_date, o.channel_name, o.province, o.city,
            IFNULL(d.item_count, 0), IFNULL(d.item_qty, 0), IFNULL(d.primary_category_l1, '未知品类'),
            o.order_amount, o.actual_amount, o.refund_amount, o.is_paid, o.is_refunded
     FROM dwd.dwd_order_fact o
     LEFT JOIN dim.dim_user u ON o.user_id = u.user_id
     LEFT JOIN (
       SELECT order_id, COUNT(*) AS item_count, SUM(quantity) AS item_qty, MIN(category_l1) AS primary_category_l1
       FROM dwd.dwd_order_detail_fact
       GROUP BY order_id
     ) d ON o.order_id = d.order_id`,
    `INSERT INTO dwb.dwb_product_wide
     SELECT p.product_id, p.product_name, p.category_l1, p.category_l2, p.brand_name, p.listed_date,
            IFNULL(s.order_count, 0), IFNULL(s.buyer_count, 0), IFNULL(s.item_qty, 0),
            IFNULL(s.order_amount, 0), IFNULL(s.refund_amount, 0),
            IFNULL(b.view_count, 0), IFNULL(b.cart_count, 0), IFNULL(i.stock_qty, 0)
     FROM dim.dim_product p
     LEFT JOIN (
       SELECT d.product_id, COUNT(DISTINCT d.order_id) AS order_count, COUNT(DISTINCT d.user_id) AS buyer_count,
              SUM(d.quantity) AS item_qty, SUM(d.actual_amount) AS order_amount, SUM(d.refund_amount) AS refund_amount
       FROM dwd.dwd_order_detail_fact d
       JOIN dwd.dwd_order_fact o ON d.order_id = o.order_id
       WHERE o.is_paid = 1
       GROUP BY d.product_id
     ) s ON p.product_id = s.product_id
     LEFT JOIN (
       SELECT product_id,
              SUM(CASE WHEN event_type = 'product_view' THEN 1 ELSE 0 END) AS view_count,
              SUM(CASE WHEN event_type = 'add_cart' THEN 1 ELSE 0 END) AS cart_count
       FROM dwd.dwd_behavior_fact
       GROUP BY product_id
     ) b ON p.product_id = b.product_id
     LEFT JOIN (
       SELECT product_id, SUM(stock_qty) AS stock_qty
       FROM dwd.dwd_inventory_fact
       WHERE stat_date = '${asOfDate}'
       GROUP BY product_id
     ) i ON p.product_id = i.product_id`,
    `INSERT INTO dwb.dwb_user_wide
     SELECT u.user_id, u.user_name, u.register_channel, u.user_level, u.province, u.city,
            s.first_order_date, s.last_order_date, IFNULL(s.lifetime_orders, 0), IFNULL(s.lifetime_gmv, 0), IFNULL(s.refund_amount, 0),
            IFNULL(b.view_count, 0), IFNULL(b.cart_count, 0), IFNULL(b.active_days, 0),
            CASE
              WHEN IFNULL(s.lifetime_gmv, 0) >= 20000 THEN '高价值'
              WHEN IFNULL(s.lifetime_gmv, 0) >= 6000 THEN '成长型'
              WHEN IFNULL(s.lifetime_orders, 0) >= 1 THEN '新客'
              ELSE '潜客'
            END AS value_segment
     FROM dim.dim_user u
     LEFT JOIN (
       SELECT user_id, MIN(stat_date) AS first_order_date, MAX(stat_date) AS last_order_date,
              COUNT(DISTINCT order_id) AS lifetime_orders, SUM(actual_amount) AS lifetime_gmv, SUM(refund_amount) AS refund_amount
       FROM dwd.dwd_order_fact
       WHERE is_paid = 1
       GROUP BY user_id
     ) s ON u.user_id = s.user_id
     LEFT JOIN (
       SELECT user_id,
              SUM(CASE WHEN event_type = 'product_view' THEN 1 ELSE 0 END) AS view_count,
              SUM(CASE WHEN event_type = 'add_cart' THEN 1 ELSE 0 END) AS cart_count,
              COUNT(DISTINCT stat_date) AS active_days
       FROM dwd.dwd_behavior_fact
       GROUP BY user_id
     ) b ON u.user_id = b.user_id`,

    `INSERT INTO dws.dws_order_daily
     SELECT stat_date, channel_name, COUNT(DISTINCT order_id), SUM(is_paid), COUNT(DISTINCT CASE WHEN is_paid = 1 THEN user_id ELSE NULL END),
            SUM(order_amount), SUM(CASE WHEN is_paid = 1 THEN actual_amount ELSE 0 END), SUM(refund_amount)
     FROM dwd.dwd_order_fact
     GROUP BY stat_date, channel_name`,
    `INSERT INTO dws.dws_order_category_daily
     SELECT d.stat_date, d.category_l1, d.category_l2, COUNT(DISTINCT d.order_id), COUNT(DISTINCT d.user_id),
            SUM(d.quantity), SUM(d.original_amount), SUM(d.actual_amount), SUM(d.refund_amount)
     FROM dwd.dwd_order_detail_fact d
     JOIN dwd.dwd_order_fact o ON d.order_id = o.order_id
     WHERE o.is_paid = 1
     GROUP BY d.stat_date, d.category_l1, d.category_l2`,
    `INSERT INTO dws.dws_product_daily
     SELECT p.stat_date, p.product_id, p.product_name, p.category_l1, p.brand_name,
            IFNULL(o.order_count, 0), IFNULL(o.buyer_count, 0), IFNULL(o.item_qty, 0), IFNULL(o.order_amount, 0),
            IFNULL(b.view_count, 0), IFNULL(b.cart_count, 0)
     FROM (
       SELECT d.stat_date, p.product_id, p.product_name, p.category_l1, p.brand_name
       FROM dim.dim_date d CROSS JOIN dim.dim_product p
     ) p
     LEFT JOIN (
       SELECT d.stat_date, d.product_id, COUNT(DISTINCT d.order_id) AS order_count, COUNT(DISTINCT d.user_id) AS buyer_count,
              SUM(d.quantity) AS item_qty, SUM(d.actual_amount) AS order_amount
       FROM dwd.dwd_order_detail_fact d
       JOIN dwd.dwd_order_fact o ON d.order_id = o.order_id
       WHERE o.is_paid = 1
       GROUP BY d.stat_date, d.product_id
     ) o ON p.stat_date = o.stat_date AND p.product_id = o.product_id
     LEFT JOIN (
       SELECT stat_date, product_id,
              SUM(CASE WHEN event_type = 'product_view' THEN 1 ELSE 0 END) AS view_count,
              SUM(CASE WHEN event_type = 'add_cart' THEN 1 ELSE 0 END) AS cart_count
       FROM dwd.dwd_behavior_fact
       GROUP BY stat_date, product_id
     ) b ON p.stat_date = b.stat_date AND p.product_id = b.product_id`,
    `INSERT INTO dws.dws_user_channel_daily
     SELECT d.stat_date, c.register_channel,
            IFNULL(n.new_user_count, 0), IFNULL(a.active_user_count, 0), IFNULL(o.buyer_count, 0), IFNULL(o.order_amount, 0)
     FROM dim.dim_date d
     CROSS JOIN (SELECT DISTINCT register_channel FROM dim.dim_user) c
     LEFT JOIN (
       SELECT register_date AS stat_date, register_channel, COUNT(*) AS new_user_count
       FROM dim.dim_user
       GROUP BY register_date, register_channel
     ) n ON d.stat_date = n.stat_date AND c.register_channel = n.register_channel
     LEFT JOIN (
       SELECT b.stat_date, u.register_channel, COUNT(DISTINCT b.user_id) AS active_user_count
       FROM dwd.dwd_behavior_fact b JOIN dim.dim_user u ON b.user_id = u.user_id
       GROUP BY b.stat_date, u.register_channel
     ) a ON d.stat_date = a.stat_date AND c.register_channel = a.register_channel
     LEFT JOIN (
       SELECT o.stat_date, u.register_channel, COUNT(DISTINCT o.user_id) AS buyer_count, SUM(o.actual_amount) AS order_amount
       FROM dwd.dwd_order_fact o JOIN dim.dim_user u ON o.user_id = u.user_id
       WHERE o.is_paid = 1
       GROUP BY o.stat_date, u.register_channel
     ) o ON d.stat_date = o.stat_date AND c.register_channel = o.register_channel`,
    `INSERT INTO dws.dws_inventory_daily
     SELECT stat_date, category_l1, SUM(stock_qty), SUM(locked_qty)
     FROM dwd.dwd_inventory_fact
     GROUP BY stat_date, category_l1`,
    `INSERT INTO dws.dws_marketing_daily
     SELECT m.stat_date, m.channel_name, m.campaign_name, SUM(m.spend_amount), SUM(m.impressions), SUM(m.clicks),
            IFNULL(o.order_amount, 0), IFNULL(o.buyer_count, 0)
     FROM ods.ods_marketing_spend m
     LEFT JOIN (
       SELECT stat_date, channel_name, SUM(actual_amount) AS order_amount, COUNT(DISTINCT user_id) AS buyer_count
       FROM dwd.dwd_order_fact
       WHERE is_paid = 1
       GROUP BY stat_date, channel_name
     ) o ON m.stat_date = o.stat_date AND m.channel_name = o.channel_name
     GROUP BY m.stat_date, m.channel_name, m.campaign_name, o.order_amount, o.buyer_count`,
    `INSERT INTO dws.dws_user_daily
     SELECT d.stat_date, IFNULL(a.active_user_count, 0), IFNULL(o.buyer_count, 0), IFNULL(o.order_count, 0), IFNULL(o.order_amount, 0)
     FROM dim.dim_date d
     LEFT JOIN (
       SELECT stat_date, COUNT(DISTINCT user_id) AS active_user_count
       FROM dwd.dwd_behavior_fact
       GROUP BY stat_date
     ) a ON d.stat_date = a.stat_date
     LEFT JOIN (
       SELECT stat_date, COUNT(DISTINCT user_id) AS buyer_count, COUNT(DISTINCT order_id) AS order_count, SUM(actual_amount) AS order_amount
       FROM dwd.dwd_order_fact
       WHERE is_paid = 1
       GROUP BY stat_date
     ) o ON d.stat_date = o.stat_date`,

    `INSERT INTO ads.ads_dashboard_overview
     SELECT d.stat_date, IFNULL(o.gmv, 0), IFNULL(o.paid_orders, 0), IFNULL(o.buyers, 0), IFNULL(u.active_user_count, 0),
            IFNULL(o.refund_amount, 0), IFNULL(m.marketing_spend, 0),
            CASE WHEN IFNULL(m.marketing_spend, 0) = 0 THEN 0 ELSE IFNULL(o.gmv, 0) / m.marketing_spend END
     FROM dim.dim_date d
     LEFT JOIN (
       SELECT stat_date, SUM(actual_amount) AS gmv, SUM(paid_order_count) AS paid_orders, SUM(buyer_count) AS buyers, SUM(refund_amount) AS refund_amount
       FROM dws.dws_order_daily
       GROUP BY stat_date
     ) o ON d.stat_date = o.stat_date
     LEFT JOIN dws.dws_user_daily u ON d.stat_date = u.stat_date
     LEFT JOIN (
       SELECT stat_date, SUM(spend_amount) AS marketing_spend
       FROM dws.dws_marketing_daily
       GROUP BY stat_date
     ) m ON d.stat_date = m.stat_date`,
    `INSERT INTO ads.ads_category_analysis
     SELECT category_l1, category_l2, SUM(order_count), SUM(item_qty), SUM(actual_amount), SUM(refund_amount),
            CASE WHEN SUM(actual_amount) = 0 THEN 0 ELSE SUM(refund_amount) / SUM(actual_amount) END
     FROM dws.dws_order_category_daily
     GROUP BY category_l1, category_l2`,
    `INSERT INTO ads.ads_product_topn
     SELECT stat_date, rank_no, product_id, product_name, category_l1, brand_name, order_amount, item_qty, view_count
     FROM (
       SELECT stat_date, product_id, product_name, category_l1, brand_name, order_amount, item_qty, view_count,
              ROW_NUMBER() OVER (PARTITION BY stat_date ORDER BY order_amount DESC, item_qty DESC) AS rank_no
       FROM dws.dws_product_daily
       WHERE order_amount > 0
     ) t
     WHERE rank_no <= 20`,
    `INSERT INTO ads.ads_user_value_segment
     SELECT value_segment, COUNT(*), SUM(lifetime_orders), SUM(lifetime_gmv),
            CASE WHEN COUNT(*) = 0 THEN 0 ELSE SUM(lifetime_gmv) / COUNT(*) END
     FROM dwb.dwb_user_wide
     GROUP BY value_segment`,
    `INSERT INTO ads.ads_marketing_roi
     SELECT stat_date, channel_name, SUM(spend_amount), SUM(impressions), SUM(clicks), SUM(order_amount),
            CASE WHEN SUM(spend_amount) = 0 THEN 0 ELSE SUM(order_amount) / SUM(spend_amount) END
     FROM dws.dws_marketing_daily
     GROUP BY stat_date, channel_name`
  ];

  for (const [index, statement] of statements.entries()) {
    await connection.query(statement);
    console.log(`ETL ${index + 1}/${statements.length} completed.`);
  }
}

async function refreshCatalogFile() {
  const placeholders = targetSchemas.map(() => "?").join(", ");
  const [tables] = await connection.query(
    `SELECT TABLE_SCHEMA AS schema_name, TABLE_NAME AS table_name, COALESCE(TABLE_COMMENT, '') AS table_comment
     FROM information_schema.TABLES
     WHERE TABLE_SCHEMA IN (${placeholders})
     ORDER BY TABLE_SCHEMA, TABLE_NAME`,
    targetSchemas
  );
  const [columns] = await connection.query(
    `SELECT TABLE_SCHEMA AS schema_name, TABLE_NAME AS table_name, COLUMN_NAME AS column_name,
            DATA_TYPE AS data_type, COALESCE(COLUMN_COMMENT, '') AS column_comment, ORDINAL_POSITION
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA IN (${placeholders})
     ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION`,
    targetSchemas
  );
  const byName = new Map();
  for (const table of tables) {
    byName.set(`${table.schema_name}.${table.table_name}`, {
      schema_name: table.schema_name,
      table_name: table.table_name,
      table_comment: table.table_comment,
      columns: []
    });
  }
  for (const column of columns) {
    byName.get(`${column.schema_name}.${column.table_name}`)?.columns.push({
      name: column.column_name,
      data_type: column.data_type,
      comment: column.column_comment,
      sample_values: []
    });
  }
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(
    catalogPath,
    JSON.stringify(
      {
        tables: [...byName.values()],
        terms: [
          "GMV: 商品交易总额，本演示数仓使用 dwd/dws 中的 actual_amount 或 order_amount 聚合，默认优先 SUM(actual_amount)。",
          "订单金额: 商品明细原始金额扣减优惠前的下单金额，可使用 SUM(order_amount) 或 SUM(original_amount)。",
          "实付金额: 用户成功支付的业务口径，通常使用 SUM(actual_amount)。",
          "客单价: 平均每单消费金额，明细表使用 SUM(actual_amount) / COUNT(DISTINCT order_id)，汇总表使用 SUM(actual_amount 或 GMV) / SUM(paid_order_count 或 order_count)。",
          "退款金额: 成功退款金额，来自 ods_order_refund，经 dwd_refund_fact 汇总到 DWS/ADS。",
          "退款率: 默认金额退款率使用 SUM(refund_amount) / SUM(actual_amount 或 GMV)；用户明确询问订单退款率时使用退款订单数 / 总订单数。",
          "品类 GMV: 来自 dws_order_category_daily，按 category_l1/category_l2 聚合。",
          "ROI: 营销渠道 GMV / 营销花费，来自 ads_marketing_roi。"
        ]
      },
      null,
      2
    ),
    "utf8"
  );
  console.log(`Catalog refreshed at ${catalogPath}.`);
}

async function refreshRunningApiCatalog() {
  const apiPort = Number(process.env.API_PORT ?? 8001);
  try {
    const response = await fetch(`http://127.0.0.1:${apiPort}/api/catalog/refresh`, { method: "POST" });
    if (response.ok) {
      const payload = await response.json();
      console.log(`Running API catalog refreshed: ${payload.tables} tables.`);
    }
  } catch {
    console.log("Running API catalog refresh skipped; API is not reachable.");
  }
}

async function printSummary() {
  const checks = [
    "SELECT COUNT(*) AS cnt FROM ods.ods_order_info",
    "SELECT COUNT(*) AS cnt FROM dwd.dwd_order_fact",
    "SELECT COUNT(*) AS cnt FROM dws.dws_order_category_daily",
    "SELECT COUNT(*) AS cnt FROM ads.ads_dashboard_overview",
    "SELECT SUM(actual_amount) AS dwd_gmv FROM dwd.dwd_order_fact WHERE is_paid = 1",
    "SELECT SUM(actual_amount) AS dws_gmv FROM dws.dws_order_daily",
    "SELECT SUM(gmv) AS ads_gmv FROM ads.ads_dashboard_overview"
  ];
  for (const sql of checks) {
    const [rows] = await connection.query(sql);
    console.log(`${sql} -> ${JSON.stringify(rows[0])}`);
  }
}

function createRng(seed) {
  let value = seed >>> 0;
  return () => {
    value += 0x6d2b79f5;
    let result = value;
    result = Math.imul(result ^ (result >>> 15), result | 1);
    result ^= result + Math.imul(result ^ (result >>> 7), result | 61);
    return ((result ^ (result >>> 14)) >>> 0) / 4294967296;
  };
}

function choose(rng, values) {
  return values[Math.floor(rng() * values.length)];
}

function weighted(rng, items) {
  const total = items.reduce((sum, item) => sum + item[1], 0);
  let point = rng() * total;
  for (const [value, weight] of items) {
    point -= weight;
    if (point <= 0) return value;
  }
  return items[items.length - 1][0];
}

function int(rng, min, max) {
  return Math.floor(rng() * (max - min + 1)) + min;
}

function money(value) {
  return Number(Number(value).toFixed(2));
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function addDays(date, days) {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

function todayInTimeZone(timeZone) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

function enumerateDates(start, end) {
  const dates = [];
  for (let current = start; current <= end; current = addDays(current, 1)) {
    dates.push(current);
  }
  return dates;
}

function offsetSeconds(value, seconds) {
  const date = new Date(value.replace(" ", "T") + "Z");
  date.setUTCSeconds(date.getUTCSeconds() + seconds);
  return date.toISOString().slice(0, 19).replace("T", " ");
}
