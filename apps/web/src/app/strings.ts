export const messages = {
  'zh-CN': {
    workspace: '工作空间', folders: '工作目录', name: '目录名称', access: '访问权限', status: '挂载状态',
    online: '可用', offlineRoot: '离线', RO: '只读', RW: '读写', refresh: '刷新',
    empty: '尚未授权工作目录', guide: '如何添加目录',
    hint: '在部署端挂载存放 Compose 文件的目录，然后重新启动工作台。',
    step1: '在 deploy/roots.json 中声明目录：', step2: '在 Compose 的 studio.volumes 下添加只读挂载，替换左侧路径：',
    step3: '在仓库根目录执行以下命令，再刷新本页：',
    local: '本机访问', password: '密码访问', proxy: '代理访问', logout: '退出', unlock: '解锁工作空间',
    secret: '实例密码', invalid: '密码错误或会话已失效，请重试。', loading: '正在连接实例…',
    offline: '无法连接实例服务', database: '数据库暂不可用', conflict: '偏好已在其他设备更改，请刷新后重新选择。',
    unknown: '无法读取实例状态', denied: '访问已失效，请重新连接。', retry: '重新连接',
  },
}
export type Copy = typeof messages['zh-CN']
