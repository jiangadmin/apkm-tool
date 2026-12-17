'use strict';

const RISK_ORDER = {
  dangerous: 0,
  special: 1,
  normal: 2,
  vendor: 3,
};

const RISK_LABEL = {
  dangerous: '高危权限',
  special: '特殊权限',
  normal: '普通权限',
  vendor: '厂商/自定义',
};

const TABLE = {
  // Dangerous / Runtime permissions
  'android.permission.CAMERA': { title: '相机', description: '拍摄照片、录制视频或扫码', group: '相机与媒体', risk: 'dangerous' },
  'android.permission.RECORD_AUDIO': { title: '麦克风录音', description: '录制音频、语音输入或通话', group: '相机与媒体', risk: 'dangerous' },
  'android.permission.ACCESS_FINE_LOCATION': { title: '精确位置', description: '通过 GPS/网络获取设备精确地理位置', group: '位置信息', risk: 'dangerous' },
  'android.permission.ACCESS_COARSE_LOCATION': { title: '大致位置', description: '通过基站或 Wi-Fi 获取大致地理位置', group: '位置信息', risk: 'dangerous' },
  'android.permission.ACCESS_BACKGROUND_LOCATION': { title: '后台定位', description: '应用在后台运行时持续访问设备位置', group: '位置信息', risk: 'dangerous' },
  'android.permission.READ_EXTERNAL_STORAGE': { title: '读取外部存储', description: '读取手机存储空间中的文件与媒体内容', group: '存储与文件', risk: 'dangerous' },
  'android.permission.WRITE_EXTERNAL_STORAGE': { title: '写入外部存储', description: '在手机存储空间中修改或删除文件', group: '存储与文件', risk: 'dangerous' },
  'android.permission.READ_MEDIA_IMAGES': { title: '读取照片和图片', description: '访问共享存储空间中的图片文件', group: '存储与文件', risk: 'dangerous' },
  'android.permission.READ_MEDIA_VIDEO': { title: '读取视频', description: '访问共享存储空间中的视频文件', group: '存储与文件', risk: 'dangerous' },
  'android.permission.READ_MEDIA_AUDIO': { title: '读取音频文件', description: '访问共享存储空间中的音乐和音频', group: '存储与文件', risk: 'dangerous' },
  'android.permission.READ_MEDIA_VISUAL_USER_SELECTED': { title: '读取用户选定的媒体', description: '访问用户手动授权的部分照片或视频', group: '存储与文件', risk: 'dangerous' },
  'android.permission.ACCESS_MEDIA_LOCATION': { title: '读取媒体位置信息', description: '读取照片/视频 EXIF 中的拍摄地点', group: '位置信息', risk: 'dangerous' },
  'android.permission.READ_CONTACTS': { title: '读取通讯录', description: '读取设备中的联系人数据', group: '通讯录与日历', risk: 'dangerous' },
  'android.permission.WRITE_CONTACTS': { title: '修改通讯录', description: '新增、修改或删除联系人数据', group: '通讯录与日历', risk: 'dangerous' },
  'android.permission.GET_ACCOUNTS': { title: '读取设备账号', description: '获取设备已登录的系统账户列表', group: '通讯录与日历', risk: 'dangerous' },
  'android.permission.READ_CALENDAR': { title: '读取日历', description: '读取日程活动和提醒', group: '通讯录与日历', risk: 'dangerous' },
  'android.permission.WRITE_CALENDAR': { title: '修改日历', description: '创建、修改或删除日程活动', group: '通讯录与日历', risk: 'dangerous' },
  'android.permission.READ_PHONE_STATE': { title: '读取手机状态', description: '获取通话状态、运营商信息及设备标识', group: '电话与短信', risk: 'dangerous' },
  'android.permission.READ_PHONE_NUMBERS': { title: '读取本机号码', description: '获取设备 SIM 卡的电话号码', group: '电话与短信', risk: 'dangerous' },
  'android.permission.CALL_PHONE': { title: '直接拨打电话', description: '无需通过拨号界面直接发起电话呼叫', group: '电话与短信', risk: 'dangerous' },
  'android.permission.READ_CALL_LOG': { title: '读取通话记录', description: '查看设备的历史来电与去电记录', group: '电话与短信', risk: 'dangerous' },
  'android.permission.WRITE_CALL_LOG': { title: '修改通话记录', description: '新增或删除设备通话记录', group: '电话与短信', risk: 'dangerous' },
  'android.permission.SEND_SMS': { title: '发送短信', description: '直接发送短信（可能产生资费）', group: '电话与短信', risk: 'dangerous' },
  'android.permission.RECEIVE_SMS': { title: '接收短信', description: '监听并读取收到的短信内容', group: '电话与短信', risk: 'dangerous' },
  'android.permission.READ_SMS': { title: '读取短信', description: '读取手机中已保存的短信内容', group: '电话与短信', risk: 'dangerous' },
  'android.permission.POST_NOTIFICATIONS': { title: '发送通知', description: '在状态栏与锁屏展示应用通知（Android 13+）', group: '通知与系统', risk: 'dangerous' },
  'android.permission.BLUETOOTH_SCAN': { title: '扫描附近蓝牙设备', description: '发现并扫描周边的蓝牙设备（Android 12+）', group: '蓝牙与附近设备', risk: 'dangerous' },
  'android.permission.BLUETOOTH_CONNECT': { title: '连接蓝牙设备', description: '与已配对的蓝牙设备建立连接（Android 12+）', group: '蓝牙与附近设备', risk: 'dangerous' },
  'android.permission.BLUETOOTH_ADVERTISE': { title: '蓝牙广播', description: '允许应用向附近蓝牙设备发送广播', group: '蓝牙与附近设备', risk: 'dangerous' },
  'android.permission.NEARBY_WIFI_DEVICES': { title: '附近 Wi-Fi 设备', description: '发现并连接附近的 Wi-Fi 直连或热点设备', group: '蓝牙与附近设备', risk: 'dangerous' },
  'android.permission.ACTIVITY_RECOGNITION': { title: '健身运动识别', description: '识别步行、跑步、骑行等身体活动状态', group: '传感器与健康', risk: 'dangerous' },
  'android.permission.BODY_SENSORS': { title: '身体传感器', description: '访问心率等健康监测传感器数据', group: '传感器与健康', risk: 'dangerous' },

  // Special / Sensitive permissions
  'android.permission.SYSTEM_ALERT_WINDOW': { title: '悬浮窗显示', description: '在其他应用界面上方显示悬浮窗口', group: '特殊敏感权限', risk: 'special' },
  'android.permission.MANAGE_EXTERNAL_STORAGE': { title: '所有文件访问权限', description: '读写设备外部存储中的全部文件（不限于媒体）', group: '特殊敏感权限', risk: 'special' },
  'android.permission.REQUEST_INSTALL_PACKAGES': { title: '请求安装未知应用', description: '允许触发安装其他 APK 安装包', group: '特殊敏感权限', risk: 'special' },
  'android.permission.REQUEST_DELETE_PACKAGES': { title: '请求卸载应用', description: '允许请求卸载设备上的其他应用', group: '特殊敏感权限', risk: 'special' },
  'android.permission.QUERY_ALL_PACKAGES': { title: '读取已安装应用列表', description: '查询设备上已安装的全部应用信息', group: '特殊敏感权限', risk: 'special' },
  'android.permission.WRITE_SETTINGS': { title: '修改系统设置', description: '修改屏幕亮度、音量等全局系统设置', group: '特殊敏感权限', risk: 'special' },
  'android.permission.PACKAGE_USAGE_STATS': { title: '查看应用使用情况', description: '读取其他应用的使用时长和前后台统计', group: '特殊敏感权限', risk: 'special' },
  'android.permission.SCHEDULE_EXACT_ALARM': { title: '设置精确闹钟', description: '安排在精确时间触发的定时任务或闹钟', group: '特殊敏感权限', risk: 'special' },
  'android.permission.USE_EXACT_ALARM': { title: '使用精确闹钟', description: '无须用户授权即可触发精确闹钟（限日历/闹钟类应用）', group: '特殊敏感权限', risk: 'special' },
  'android.permission.ACCESS_NOTIFICATION_POLICY': { title: '勿扰模式权限', description: '读取或更改系统的勿扰模式状态', group: '特殊敏感权限', risk: 'special' },
  'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS': { title: '忽略电池优化', description: '请求加入省电白名单以保持后台运行', group: '特殊敏感权限', risk: 'special' },
  'android.permission.USE_FULL_SCREEN_INTENT': { title: '全屏通知意图', description: '在锁屏或前台弹出全屏通知（如来电/闹钟）', group: '特殊敏感权限', risk: 'special' },
  'android.permission.BROADCAST_CLOSE_SYSTEM_DIALOGS': { title: '关闭系统弹窗', description: '请求关闭系统级对话框（Android 12 起受限）', group: '特殊敏感权限', risk: 'special' },

  // Normal permissions
  'android.permission.INTERNET': { title: '访问网络', description: '允许应用连接互联网并进行网络通信', group: '网络与连接', risk: 'normal' },
  'android.permission.ACCESS_NETWORK_STATE': { title: '查看网络状态', description: '检测当前是否联网以及网络类型（Wi-Fi/移动数据）', group: '网络与连接', risk: 'normal' },
  'android.permission.ACCESS_WIFI_STATE': { title: '查看 Wi-Fi 状态', description: '获取当前连接的 Wi-Fi 网络信息', group: '网络与连接', risk: 'normal' },
  'android.permission.CHANGE_WIFI_STATE': { title: '更改 Wi-Fi 状态', description: '连接、断开或切换 Wi-Fi 状态', group: '网络与连接', risk: 'normal' },
  'android.permission.CHANGE_NETWORK_STATE': { title: '更改网络连接状态', description: '修改设备网络连接状态', group: '网络与连接', risk: 'normal' },
  'android.permission.NFC': { title: 'NFC 近场通信', description: '使用 NFC 感应读卡或近场通信', group: '网络与连接', risk: 'normal' },
  'android.permission.BLUETOOTH': { title: '蓝牙通信（旧版）', description: '连接已配对的蓝牙设备（Android 11 及以下）', group: '蓝牙与附近设备', risk: 'normal' },
  'android.permission.BLUETOOTH_ADMIN': { title: '蓝牙管理（旧版）', description: '发现和配对蓝牙设备（Android 11 及以下）', group: '蓝牙与附近设备', risk: 'normal' },
  'android.permission.VIBRATE': { title: '控制振动', description: '触发设备振动反馈', group: '设备与交互', risk: 'normal' },
  'android.permission.WAKE_LOCK': { title: '防止休眠', description: '保持屏幕常亮或 CPU 在后台短暂唤醒', group: '设备与交互', risk: 'normal' },
  'android.permission.RECEIVE_BOOT_COMPLETED': { title: '开机自启动', description: '设备启动完成后接收系统广播以恢复服务或提醒', group: '通知与系统', risk: 'normal' },
  'android.permission.FOREGROUND_SERVICE': { title: '前台服务', description: '在状态栏显示通知的情况下执行持续性后台任务', group: '通知与系统', risk: 'normal' },
  'android.permission.USE_BIOMETRIC': { title: '生物识别认证', description: '使用指纹、面部等生物识别硬件验证身份', group: '安全与认证', risk: 'normal' },
  'android.permission.USE_FINGERPRINT': { title: '指纹识别（旧版）', description: '使用指纹硬件进行身份验证', group: '安全与认证', risk: 'normal' },
  'android.permission.MODIFY_AUDIO_SETTINGS': { title: '修改音频设置', description: '调节音量、扬声器或音频路由设置', group: '设备与交互', risk: 'normal' },
  'android.permission.FLASHLIGHT': { title: '控制闪光灯', description: '开关摄像头闪光灯/手电筒', group: '设备与交互', risk: 'normal' },
  'android.permission.DOWNLOAD_WITHOUT_NOTIFICATION': { title: '静默下载', description: '使用系统下载管理器下载文件且不在通知栏提示', group: '网络与连接', risk: 'normal' },
  'android.permission.HIGH_SAMPLING_RATE_SENSORS': { title: '高采样率传感器', description: '以超过 200Hz 的频率读取加速度/陀螺仪传感器', group: '传感器与健康', risk: 'normal' },
  'android.permission.ACCESS_ADSERVICES_AD_ID': { title: '隐私沙盒广告 ID', description: '访问 Android Privacy Sandbox 广告标识接口', group: '广告与统计', risk: 'normal' },
  'android.permission.ACCESS_ADSERVICES_ATTRIBUTION': { title: '广告归因 API', description: '使用 Android 广告归因分析接口', group: '广告与统计', risk: 'normal' },
  'android.permission.ACCESS_ADSERVICES_TOPICS': { title: '广告主题 API', description: '访问 Android Privacy Sandbox 兴趣主题接口', group: '广告与统计', risk: 'normal' },
  'com.google.android.gms.permission.AD_ID': { title: 'Google 广告 ID', description: '读取 Google Play 服务的广告标识符（用于广告/归因）', group: '广告与统计', risk: 'normal' },
  'com.google.android.c2dm.permission.RECEIVE': { title: 'Firebase/GCM 推送接收', description: '接收来自 Google Firebase Cloud Messaging 的消息推送', group: '推送与统计', risk: 'normal' },
  'com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE': { title: '安装来源归因', description: '从 Google Play 获取应用安装推广来源信息', group: '广告与统计', risk: 'normal' },
  'com.google.android.providers.gsf.permission.READ_GSERVICES': { title: '读取 Google 服务配置', description: '读取 Google 服务框架配置信息', group: '推送与统计', risk: 'normal' },
  'com.android.vending.BILLING': { title: 'Google Play 应用内购买', description: '支持通过 Google Play 结算进行内购或订阅', group: '支付与服务', risk: 'normal' },
  'com.android.vending.CHECK_LICENSE': { title: 'Google Play 授权校验', description: '校验应用是否通过 Google Play 合法授权', group: '支付与服务', risk: 'normal' },
  'com.android.launcher.permission.INSTALL_SHORTCUT': { title: '创建桌面快捷方式', description: '在手机主屏幕上添加应用快捷图标', group: '设备与交互', risk: 'normal' },
};

function resolvePermission(rawName, maxSdkVersion = null) {
  const shortName = rawName.split('.').pop() || rawName;
  const known = TABLE[rawName];
  if (known) {
    return {
      id: rawName,
      rawName,
      shortName,
      title: known.title,
      description: known.description,
      group: known.group,
      risk: known.risk,
      riskLabel: RISK_LABEL[known.risk],
      maxSdkVersion,
    };
  }

  if (rawName.startsWith('android.permission.FOREGROUND_SERVICE_')) {
    const svcType = rawName.slice('android.permission.FOREGROUND_SERVICE_'.length);
    return {
      id: rawName,
      rawName,
      shortName,
      title: `前台服务 (${svcType})`,
      description: '声明特定类型的前台运行服务（Android 14+ 规范）',
      group: '通知与系统',
      risk: 'normal',
      riskLabel: RISK_LABEL.normal,
      maxSdkVersion,
    };
  }

  const lower = rawName.toLowerCase();
  if (lower.includes('badge') || lower.includes('launcher')) {
    return {
      id: rawName,
      rawName,
      shortName,
      title: '桌面角标 / 启动器适配',
      description: '用于在不同品牌手机桌面显示未读红点或角标数量',
      group: '厂商适配',
      risk: 'vendor',
      riskLabel: RISK_LABEL.vendor,
      maxSdkVersion,
    };
  }

  if (rawName.endsWith('DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION')) {
    return {
      id: rawName,
      rawName,
      shortName,
      title: 'AndroidX 内部广播保护',
      description: 'AndroidX 库自动生成的私有权限，防止外部应用伪造内部广播',
      group: '应用私有权限',
      risk: 'vendor',
      riskLabel: RISK_LABEL.vendor,
      maxSdkVersion,
    };
  }

  if (lower.includes('c2d_message') || lower.includes('push') || lower.includes('mipush')) {
    return {
      id: rawName,
      rawName,
      shortName,
      title: '消息推送通道权限',
      description: '用于接收推送服务的私有通道权限',
      group: '推送与统计',
      risk: 'vendor',
      riskLabel: RISK_LABEL.vendor,
      maxSdkVersion,
    };
  }

  if (rawName.startsWith('android.permission.')) {
    return {
      id: rawName,
      rawName,
      shortName,
      title: shortName.replace(/_/g, ' '),
      description: 'Android 系统标准权限',
      group: '系统其他权限',
      risk: 'normal',
      riskLabel: RISK_LABEL.normal,
      maxSdkVersion,
    };
  }

  return {
    id: rawName,
    rawName,
    shortName,
    title: shortName,
    description: '第三方 SDK、手机厂商或应用自定义权限',
    group: '厂商/自定义权限',
    risk: 'vendor',
    riskLabel: RISK_LABEL.vendor,
    maxSdkVersion,
  };
}

function sortPermissions(list) {
  return list.slice().sort((a, b) => {
    const oa = RISK_ORDER[a.risk] ?? 99;
    const ob = RISK_ORDER[b.risk] ?? 99;
    if (oa !== ob) return oa - ob;
    return a.rawName.localeCompare(b.rawName);
  });
}

module.exports = { resolvePermission, sortPermissions, RISK_ORDER, RISK_LABEL };
