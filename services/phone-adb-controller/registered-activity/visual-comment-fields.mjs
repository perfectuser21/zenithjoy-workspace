export const visualCommentFields={
  profile_nickname:'个人原生主页或显示同一人的名片菜单上，唯一明确显示的本人昵称。',
  personal_profile:'明确显示个人主页且有本人抖音号时填 personal；认证企业、机构、类型不清填 null。',
  profile_more_bounds:'本人原生主页打开“更多”的唯一可见按钮矩形 [x1,y1][x2,y2]。',
  profile_share_bounds:'本人名片菜单唯一“分享名片”控件的可点击矩形 [x1,y1][x2,y2]。',
  search_open_bounds:'原生页面进入搜索的唯一可见放大镜或搜索入口（与输入框分开）的矩形 [x1,y1][x2,y2]。',
  comment_scroll_bounds:'原生评论列表可滚动区域矩形 [x1,y1][x2,y2]，排除输入框、操作栏、视频与其他页面；不能确定填 null。',
  comments_bounds:'当前作品详情页原生评论面板入口的可点击矩形 [x1,y1][x2,y2]。',
  comment_row_bounds:'所选整条评论的独立可见矩形 [x1,y1][x2,y2]。无法排除相邻行或归属不清填 null。',
  comment_avatar_bounds:'所选这条评论作者头像的独立可见可点击矩形 [x1,y1][x2,y2]。',
  comment_author:'原生界面标注所选评论为作品作者填 author，可明确是普通评论者填 commenter；不清楚填 null。',
  comment_region:'所选评论行公开显示的属地原文，未显示填 null。',
  comment_time:'所选评论行显示的时间原文，未显示填 null。',
  profile_ip:'个人原生主页明确标示的 IP 属地值（不含标签），未显示填 null。'
};
