// 阶段 3 等价迁移：app_electron/prompt-parser.cjs → TypeScript。
// NAI5 提示词解析、自动分类与内置中英互译（纯函数，无文件读写）。
// 纪律：常量词典与函数体逐字保持旧逻辑；仅 module.exports→export、参数/动态变量补类型。
// 注意：WORD_DICT 内存在重复键（如 dress/long/shirt），属既有数据，阶段 3 禁止顺手去重。

import { normalizeTextKey } from './text-key';

const CATEGORY_TREE = [
  { key: '画师', layout: 'cards', sectionGroup: '画师' },
  { key: '画师/2D', parent: '画师', label: '2D', layout: 'cards', sectionGroup: '画师' },
  { key: '画师/油画', parent: '画师', label: '油画', layout: 'cards', sectionGroup: '画师' },
  { key: '画质', layout: 'compact', sectionGroup: '画面与风格' },
  { key: '画风', layout: 'compact', sectionGroup: '画面与风格' },
  { key: '肌肤与材质', layout: 'compact', sectionGroup: '画面与风格' },
  { key: '光影', layout: 'compact', sectionGroup: '画面与风格' },
  { key: '色彩', layout: 'compact', sectionGroup: '画面与风格' },
  { key: '人物与角色', layout: 'compact', sectionGroup: '主体与场景' },
  { key: '动作与姿势', layout: 'compact', sectionGroup: '主体与场景' },
  { key: '服装', layout: 'compact', sectionGroup: '主体与场景' },
  { key: '表情', layout: 'compact', sectionGroup: '主体与场景' },
  { key: '背景', layout: 'compact', sectionGroup: '主体与场景' },
  { key: '构图与镜头', layout: 'compact', sectionGroup: '主体与场景' },
  { key: '其他', layout: 'compact', sectionGroup: '其他与留档' },
  { key: '整合串', layout: 'cards', sectionGroup: '其他与留档' }
];

const CATEGORY_KEYS = CATEGORY_TREE.map(c => c.key);
const MERGE_STRING = '整合串';
// 侧栏目录的初始默认值：从 CATEGORY_TREE 的 sectionGroup 派生，首次初始化写入 sections.json。
// 之后目录可增删改名，以 sections.json 为准；这里的顺序决定初始展示顺序。
const DEFAULT_SECTIONS = [
  { key: '画师', label: '画师' },
  { key: '画面与风格', label: '画面与风格' },
  { key: '主体与场景', label: '主体与场景' },
  { key: '其他与留档', label: '其他' }
];

// 段落标记：半角 <画风>、全角 ＜画风＞、书名号式 〈画风〉 都算，不是 tag。
const SECTION_MARKER_RE = /^[<＜〈]\s*([^<>＜＞〈〉]{1,24})\s*[>＞〉]$/;
function isSectionMarker(value: any): boolean { return SECTION_MARKER_RE.test(String(value || '').trim()); }

// 段落标记 <画师> 或行首 "质量词:" 等映射
const SECTION_MAP = new Map([
  ['画师', '画师/2D'], ['artist', '画师/2D'], ['artists', '画师/2D'], ['画师串', '画师/2D'], ['2d', '画师/2D'], ['画师/2d', '画师/2D'],
  ['油画', '画师/油画'], ['画师/油画', '画师/油画'],
  ['画质', '画质'], ['质量', '画质'], ['质量词', '画质'], ['质量标签', '画质'], ['quality', '画质'],
  ['画风', '画风'], ['风格', '画风'], ['style', '画风'], ['画风与基础风格', '画风'], ['基础风格', '画风'],
  ['整体质量', '画质'], ['整体画质', '画质'], ['线条与绘画', '画风'], ['绘画风格', '画风'], ['光影补充', '光影'],
  ['肌肤与材质', '肌肤与材质'], ['肌肤', '肌肤与材质'], ['材质', '肌肤与材质'], ['皮肤', '肌肤与材质'],
  ['光影', '光影'], ['光影与材质', '光影'], ['光照', '光影'], ['光线', '光影'], ['lighting', '光影'],
  ['色彩', '色彩'], ['颜色', '色彩'], ['色调', '色彩'], ['配色', '色彩'], ['color', '色彩'],
  ['背景', '背景'], ['场景', '背景'], ['构图与场景', '背景'], ['background', '背景'],
  ['人物与角色', '人物与角色'], ['人物', '人物与角色'], ['角色', '人物与角色'], ['外貌和身体', '人物与角色'], ['character', '人物与角色'],
  ['动作与姿势', '动作与姿势'], ['动作', '动作与姿势'], ['姿势', '动作与姿势'], ['动作姿势', '动作与姿势'], ['pose', '动作与姿势'],
  ['服装', '服装'], ['衣着', '服装'], ['衣服', '服装'], ['穿搭', '服装'], ['outfit', '服装'],
  ['表情', '表情'], ['神态', '表情'], ['expression', '表情'],
  ['构图与镜头', '构图与镜头'], ['构图', '构图与镜头'], ['镜头', '构图与镜头'], ['视角', '构图与镜头'], ['camera', '构图与镜头'],
  ['其他', '其他'], ['整合串', '整合串']
]);

// 关键词规则。命中得分按关键词长度累计，得分最高者胜出；全不命中则不分类，交给人工确认。
const RULES = [
  {
    cat: '画师/2D',
    words: ['artist:', 'artist :', 'artist_name', 'by artist', 'drawn by', '画师']
  },
  {
    cat: '画质',
    words: [
      'masterpiece', 'best quality', 'high quality', 'amazing quality', 'great quality', 'good quality',
      'normal quality', 'low quality', 'worst quality', 'very aesthetic', 'aesthetic', 'absurdres',
      'highres', 'high resolution', 'ultra detailed', 'extremely detailed', 'intricate details',
      'fine details', 'refined details', 'sharp details', 'polished finish', 'high-end', 'intricate',
      'year 20', 'official art', '8k', '4k', 'uhd', 'hdr', 'raw photo', 'quality',
      '杰作', '最佳画质', '高画质', '高质量', '超精细', '精致细节', '极致细节', '画质'
    ]
  },
  {
    cat: '画风',
    words: [
      'artist collaboration', 'semi-realistic', 'photorealistic', 'realistic rendering', '2d illustration',
      'digital painting', 'oil painting', 'painting (medium)', 'clean line art', 'line art', 'lineart',
      'watercolor', 'gouache', 'acrylic', 'pastel (medium)', 'ink (medium)', 'sketch', 'monochrome',
      'greyscale', 'cel shading', 'flat color', 'soft gradient shading', 'smooth shading', 'delicate rendering',
      'painterly', 'impasto', 'brushstroke', 'anime', 'illustration', 'painting', 'cg', 'rendering',
      'render', 'pbr', 'physically based rendering', 'character modeling', '3d', '2.5d', '2d',
      'shading', 'stylized', 'pixel art', 'chibi', 'manga', 'comic', 'artstyle', 'style', '(medium)',
      '画风', '风格', '厚涂', '平涂', '赛璐璐', '水彩', '手绘', '线稿', '插画', '写实', '二次元'
    ]
  },
  {
    cat: '肌肤与材质',
    words: [
      'realistic skin', 'skin texture', 'skin shader', 'skin pores', 'skin microtexture', 'skin highlights',
      'skin translucency', 'skin rendering', 'skin shading', 'skin material', 'subsurface', 'microtexture',
      'pores', 'skin', 'texture', 'material', 'fabric', 'leather', 'metal', 'metallic', 'wooden', 'wood',
      'silk', 'satin', 'velvet', 'lace', 'denim', 'porcelain', 'crystal', 'glass', 'fur', 'translucent',
      'shader', 'glossy', 'matte', 'sweat', 'wet',
      '肌肤', '皮肤', '材质', '质感', '纹理', '毛孔', '木质', '金属', '丝绸', '皮革', '通透'
    ]
  },
  {
    cat: '光影',
    words: [
      'subsurface scattering', 'global illumination', 'ambient occlusion', 'ray tracing', 'cinematic lighting',
      'studio lighting', 'dramatic lighting', 'soft sunset light', 'sunset light', 'sunlight', 'moonlight',
      'starlight', 'backlight', 'backlighting', 'rim light', 'rim lighting', 'volumetric lighting',
      'volumetric', 'god rays', 'crepuscular rays', 'tyndall', 'chiaroscuro', 'lens flare', 'specular',
      'illumination', 'lighting', 'light', 'shadow', 'shadows', 'reflection', 'reflections', 'glow',
      'glowing', 'bloom', 'contrast', 'sunset', 'sunrise', 'twilight', 'dusk', 'dawn', 'dark', 'dim', 'bright',
      '光影', '光照', '光线', '阴影', '逆光', '夕阳', '阳光', '月光', '柔光', '高光', '反射', '暗调', '昏暗'
    ]
  },
  {
    cat: '色彩',
    words: [
      'warm color palette', 'cool color palette', 'blue-gray color palette', 'color palette', 'muted colors',
      'muted color', 'soft colors', 'soft color', 'cool tones', 'warm tones', 'pale tones', 'pale tone',
      'low saturation', 'high saturation', 'palette', 'saturation', 'grayscale', 'vibrant', 'vivid',
      'muted', 'pastel', 'pale', 'color', 'colour', 'colors', 'colours', 'tone', 'tones', 'hue', 'sepia',
      '色彩', '颜色', '色调', '配色', '暖色', '冷色', '饱和度', '柔和色', '淡色', '苍白'
    ]
  },
  {
    cat: '背景',
    words: [
      'detailed background', 'simple background', 'white background', 'transparent background',
      'blurry background', 'gradient background', 'background', 'backdrop', 'scenery', 'environment',
      'bookshelf', 'wooden shelf', 'shelf', 'sky', 'clouds', 'cloud', 'room', 'bedroom', 'classroom',
      'library', 'indoor', 'indoors', 'outdoor', 'outdoors', 'landscape', 'city', 'cityscape', 'street',
      'forest', 'woods', 'garden', 'beach', 'ocean', 'sea', 'lake', 'river', 'mountain', 'night',
      'window', 'curtains', 'wall', 'floor', 'desk', 'table', 'chair', 'bed', 'bokeh',
      '细致的背景', '简单背景', '纯白背景', '详细背景', '背景', '场景', '室内', '室外', '天空', '房间', '书架', '地板', '窗户', '森林', '街道'
    ]
  },
  {
    cat: '服装',
    words: [
      'school uniform', 'military uniform', 'wedding dress', 'china dress', 'high heels', 'thighhighs',
      'pantyhose', 'stockings', 'swimsuit', 'lingerie', 'underwear', 'kimono', 'yukata', 'cheongsam',
      'qipao', 'hanfu', 'shirt', 't-shirt', 'blouse', 'sweater', 'cardigan', 'hoodie', 'jacket', 'coat',
      'suit', 'skirt', 'miniskirt', 'dress', 'uniform', 'maid', 'apron', 'pants', 'shorts', 'jeans',
      'shoes', 'boots', 'hat', 'beret', 'crown', 'glasses', 'sunglasses', 'gloves', 'socks', 'barefoot',
      'clothes', 'clothing', 'outfit', 'wear', 'wearing', 'costume', 'ribbon', 'bow', 'necktie', 'scarf',
      'necklace', 'earrings', 'jewelry', 'bikini', 'sleeves', 'collar', 'armor',
      '服装', '衣服', '衣着', '穿搭', '衬衫', '外套', '裙子', '连衣裙', '制服', '校服', '女仆', '和服', '旗袍', '丝袜', '鞋子', '靴子', '手套', '泳装'
    ]
  },
  {
    cat: '表情',
    words: [
      'warm and understanding smile', 'thoughtful expression', 'expressionless', 'open mouth', 'closed mouth',
      'closed eyes', 'half-closed eyes', 'one eye closed', 'parted lips', 'v-shaped eyebrows', 'smile',
      'smiling', 'expression', 'thoughtful', 'pensive', 'gentle', 'blush', 'blushing', 'tears', 'crying',
      'angry', 'annoyed', 'frown', 'scowl', 'pout', 'pouting', 'smirk', 'grin', 'laughing', 'laugh',
      'happy', 'sad', 'serious', 'surprised', 'shy', 'embarrassed', 'sleepy', 'wink', 'eyebrows', 'sigh',
      '表情', '神态', '微笑', '笑容', '大笑', '苦笑', '哭泣', '流泪', '眼泪', '脸红', '害羞', '生气', '皱眉', '嘟嘴', '若有所思', '沉思', '温柔'
    ]
  },
  {
    cat: '动作与姿势',
    words: [
      'standing next to', 'sitting on floor', 'sitting on', 'lying on', 'looking at viewer', 'looking at',
      'looking back', 'looking up', 'looking down', 'looking away', 'crossed legs', 'crossed arms',
      'hand on hip', 'arms up', 'spread arms', 'head tilt', 'v sign', 'peace sign', 'standing', 'sitting',
      'lying', 'walking', 'running', 'jumping', 'floating', 'flying', 'kneeling', 'crouching', 'squatting',
      'leaning', 'stretching', 'reaching', 'touching', 'holding', 'carrying', 'grabbing', 'hugging',
      'touching the wooden shelf', 'touching the wooden', 'touching the shelf', 'touching', 'holding', 'carrying', 'grabbing', 'hugging',
      'standing next to wooden bookshelf', 'sitting on floor holding',
      'embracing', 'kissing', 'pointing', 'waving', 'pose', 'posing', 'action', 'reading', 'drinking',
      'eating', 'sleeping', 'resting', 'looking',
      '动作', '姿势', '站立', '站在', '坐着', '坐在', '躺着', '行走', '奔跑', '跳跃', '跪姿', '蹲姿', '依靠', '触摸', '轻触', '拿着', '手持', '握着', '拥抱', '看向', '注视', '抬头', '低头', '回头', '歪头'
    ]
  },
  {
    cat: '构图与镜头',
    words: [
      'depth of field', 'shallow depth of field', 'close-up', 'extreme close-up', 'from above', 'from below',
      'from side', 'from behind', 'wide shot', 'cowboy shot', 'upper body', 'lower body', 'full body',
      'dutch angle', 'high angle', 'low angle', 'wide angle', 'bird\'s-eye view', 'worm\'s-eye view',
      'rule of thirds', 'out of frame', 'composition', 'camera', 'perspective', 'foreshortening',
      'angle', 'lens', 'focus', 'framing', 'panorama', 'portrait', 'headshot', 'cropped', 'pov', 'fisheye',
      '构图', '镜头', '视角', '特写', '近景', '远景', '全身', '半身', '上半身', '俯视', '仰视', '侧视', '背影', '景深', '广角', '透视', '对称'
    ]
  },
  {
    cat: '人物与角色',
    words: [
      '1girl', '2girls', '3girls', 'multiple girls', '1boy', '2boys', 'multiple boys', 'solo',
      'arknights', 'blue archive', 'genshin impact', 'honkai', 'star rail', 'zenless zone zero',
      'wuthering waves', 'azur lane', 'fate/', 'grand order', 'hololive', 'touhou', 'vocaloid',
      'umamusume', 'idolmaster', 'nikke', 'girls\' frontline', 'cyberpunk',
      'long hair', 'short hair', 'twintails', 'ponytail', 'braid', 'bangs', 'ahoge', 'animal ears',
      'cat ears', 'fox ears', 'elf ears', 'girl', 'boy', 'woman', 'man', 'character', 'hair', 'eyes',
      'face', 'body', 'breasts', 'thighs', 'arms', 'legs', 'hands', 'wings', 'tail', 'horns', 'halo',
      'wrinkles', 'mole', 'freckles',
      '人物', '角色', '女孩', '少女', '男孩', '女性', '男性', '长发', '短发', '双马尾', '单马尾', '眼睛', '身材', '兽耳', '猫耳', '翅膀', '尾巴', '明日方舟', '碧蓝档案', '原神', '崩坏', '绝区零', '鸣潮'
    ]
  }
];

// 非角色括号后缀（用于区分 `painting (medium)` vs `shu (arknights)`）
const NON_CHAR_PARENS = new Set([
  'medium', 'style', 'lighting', 'framing', 'angle', 'composition', 'color', 'colour', 'texture',
  'background', 'object', 'clothes', 'clothing', 'pose', 'expression', 'emotion', 'effect', 'meta', 'source'
]);

// ==================== 内置词典与组合式翻译 ====================
const EXACT_DICT = new Map([
  // 画质与通用
  ['masterpiece', '杰作'],
  ['best quality', '最佳画质'],
  ['high quality', '高画质'],
  ['amazing quality', '惊艳画质'],
  ['great quality', '优秀画质'],
  ['good quality', '良好画质'],
  ['normal quality', '普通画质'],
  ['low quality', '低画质'],
  ['worst quality', '最差画质'],
  ['very aesthetic', '极具美感'],
  ['aesthetic', '唯美/美感'],
  ['absurdres', '超高分辨率'],
  ['highres', '高分辨率'],
  ['high resolution', '高分辨率'],
  ['ultra detailed', '超精细细节'],
  ['extremely detailed', '极致细节'],
  ['intricate details', '繁复精致的细节'],
  ['fine details', '细腻细节'],
  ['refined details', '精炼细节'],
  ['sharp details', '锐利细节'],
  ['polished finish', '精湛完稿度'],
  ['high-end anime illustration', '高端动漫插画'],
  ['official art', '官方原画'],
  ['year 2023', '2023年（数据集）'],
  ['year 2024', '2024年（数据集）'],
  ['year 2025', '2025年（数据集）'],
  ['year 2026', '2026年（数据集）'],
  ['artist collaboration', '多画师合作'],
  ['nsfw', 'NSFW(成人向)'],
  ['uncensored', '无修正'],
  ['unconsered', '无修正'],

  // 画风与媒介
  ['2d illustration anime', '2D动漫插画'],
  ['2d illustration', '2D插画'],
  ['anime illustration', '动漫插画'],
  ['illustration', '插画'],
  ['anime', '动漫风格'],
  ['photorealistic, painting (medium)', '照片级写实, 绘画(媒介)'],
  ['photorealistic', '照片级写实'],
  ['photorealistic rendering', '照片级写实渲染'],
  ['semi-realistic', '半写实'],
  ['semi-realistic anime cg', '半写实动漫CG'],
  ['semi-realistic 3d render', '半写实3D渲染'],
  ['3d anime character', '3D动漫角色'],
  ['high-end 3d rendering', '高端3D渲染'],
  ['cg character modeling', 'CG角色建模'],
  ['physically based rendering', '基于物理的渲染(PBR)'],
  ['pbr', '物理渲染(PBR)'],
  ['painting (medium)', '绘画(媒介)'],
  ['digital painting', '数字绘画/厚涂'],
  ['oil painting', '油画'],
  ['watercolor', '水彩'],
  ['sketch', '素描/速写'],
  ['clean line art', '干净的线稿'],
  ['line art', '线稿'],
  ['lineart', '线稿'],
  ['cel shading', '赛璐璐上色'],
  ['flat color', '平涂色彩'],
  ['smooth shading', '平滑着色'],
  ['soft gradient shading', '柔和渐变着色'],
  ['delicate rendering', '细腻渲染'],
  ['painterly', '厚涂绘感'],
  ['pixel art', '像素画'],
  ['chibi', 'Q版'],
  ['monochrome', '单色'],
  ['greyscale', '灰度'],
  ['grayscale', '灰度'],

  // 肌肤与材质
  ['realistic skin', '写实肌肤'],
  ['realistic skin rendering', '写实肌肤渲染'],
  ['realistic skin texture', '写实皮肤纹理'],
  ['realistic skin shader', '写实皮肤着色器'],
  ['realistic skin shading', '写实肌肤光影'],
  ['realistic skin material', '写实肌肤材质'],
  ['3d skin shader', '3D皮肤着色器'],
  ['subsurface scattering', '次表面散射(SSS)'],
  ['translucent skin', '通透肌肤'],
  ['soft skin translucency', '柔和肌肤通透感'],
  ['natural skin pores', '自然皮肤毛孔'],
  ['skin microtexture', '皮肤微纹理'],
  ['fine skin details', '细腻皮肤细节'],
  ['specular skin highlights', '皮肤高光反射'],
  ['natural skin specular highlights', '自然肌肤高光'],
  ['texture', '纹理/质感'],
  ['skin', '肌肤'],
  ['glossy', '光泽感'],
  ['matte', '哑光'],

  // 光影
  ['global illumination', '全局光照'],
  ['ambient occlusion', '环境光遮蔽(AO)'],
  ['ray tracing', '光线追踪'],
  ['soft studio lighting', '柔和影棚布光'],
  ['cinematic lighting', '电影感布光'],
  ['soft cinematic lighting', '柔和电影感布光'],
  ['realistic lighting', '写实光照'],
  ['dramatic lighting', '戏剧性光影'],
  ['realistic reflections', '写实反射'],
  ['soft shadows', '柔和阴影'],
  ['soft sunset light', '柔和的夕阳光线'],
  ['sunset light', '夕阳光线'],
  ['sunlight', '阳光'],
  ['moonlight', '月光'],
  ['backlight', '逆光'],
  ['backlighting', '逆光'],
  ['rim light', '轮廓光'],
  ['rim lighting', '轮廓光'],
  ['volumetric lighting', '体积光/丁达尔光'],
  ['god rays', '耶稣光/丁达尔光'],
  ['lens flare', '镜头光晕'],
  ['chiaroscuro', '明暗对照法'],
  ['bloom', '辉光'],
  ['dark', '暗调/昏暗'],
  ['bright', '明亮'],

  // 色彩
  ['muted color', '柔和暗淡色彩'],
  ['muted colors', '低饱和暗淡色彩'],
  ['soft colors', '柔和色彩'],
  ['soft color', '柔和色彩'],
  ['pale tone', '淡雅色调'],
  ['pale tones', '淡雅色调'],
  ['cool tones', '冷色调'],
  ['warm tones', '暖色调'],
  ['cool color palette', '冷色系配色'],
  ['warm color palette', '暖色系配色'],
  ['blue-gray color palette', '蓝灰配色'],
  ['low saturation', '低饱和度'],
  ['high saturation', '高饱和度'],
  ['vibrant colors', '鲜艳色彩'],
  ['pastel colors', '粉彩配色'],

  // 背景与场景
  ['simple_background', '简单背景'],
  ['simple background', '简单背景'],
  ['white background', '纯白背景'],
  ['transparent background', '透明背景'],
  ['detailed background', '精细背景'],
  ['blurry background', '虚化背景'],
  ['细致的背景', '精细背景 (detailed background)'],
  ['bokeh', '焦外虚化/散景'],
  ['indoors', '室内'],
  ['indoor', '室内'],
  ['outdoors', '室外'],
  ['outdoor', '室外'],
  ['wooden bookshelf', '木质书架'],
  ['bookshelf', '书架'],
  ['night sky', '夜空'],
  ['starry sky', '星空'],

  // 人物与角色
  ['1girl', '1个女孩'],
  ['2girls', '2个女孩'],
  ['3girls', '3个女孩'],
  ['multiple girls', '多个女孩'],
  ['1boy', '1个男孩'],
  ['2boys', '2个男孩'],
  ['solo', '单人'],
  ['shu (arknights)', '黍 (明日方舟)'],
  ['saria (arknights)', '塞雷娅 (明日方舟)'],
  ['long hair', '长发'],
  ['short hair', '短发'],
  ['twintails', '双马尾'],
  ['ponytail', '马尾辫'],
  ['bangs', '刘海'],
  ['ahoge', '呆毛'],
  ['animal ears', '兽耳'],
  ['cat ears', '猫耳'],
  ['fox ears', '狐耳'],
  ['elf ears', '精灵耳'],
  ['halo', '光环'],
  ['wings', '翅膀'],
  ['tail', '尾巴'],
  ['horns', '角'],

  // 动作、表情与构图
  ['standing next to wooden bookshelf', '站在木制书架旁'],
  ['shu touching the wooden shelf gently', '黍轻轻抚摸木架'],
  ['warm and understanding smile', '温柔善解人意的微笑'],
  ['looking at saria', '注视着塞雷娅'],
  ['saria sitting on floor holding screwdriver', '塞雷娅坐在地板上手持螺丝刀'],
  ['thoughtful expression', '若有所思的表情'],
  ['looking at viewer', '看向观众/直视镜头'],
  ['looking back', '回眸/回头看'],
  ['looking up', '抬头看'],
  ['looking down', '低头看'],
  ['looking away', '移开视线'],
  ['standing', '站立'],
  ['sitting', '坐姿'],
  ['sitting on floor', '坐在地板上'],
  ['lying', '躺姿'],
  ['kneeling', '跪姿'],
  ['crouching', '蹲姿'],
  ['squatting', '蹲姿'],
  ['leaning', '倚靠'],
  ['crossed arms', '抱臂'],
  ['crossed legs', '翘二郎腿/交叉腿'],
  ['hand on hip', '单手叉腰'],
  ['arms up', '举起双臂'],
  ['head tilt', '歪头'],
  ['peace sign', '比耶手势'],
  ['v sign', 'V字手势'],
  ['smile', '微笑'],
  ['smiling', '微笑'],
  ['blush', '脸红'],
  ['open mouth', '张嘴'],
  ['closed eyes', '闭眼'],
  ['wink', '眨眼'],
  ['tears', '眼泪'],
  ['crying', '哭泣'],
  ['angry', '生气'],
  ['serious', '严肃'],
  ['expressionless', '面无表情'],
  ['close-up', '特写镜头'],
  ['upper body', '上半身'],
  ['cowboy shot', '七分身镜头(膝上)'],
  ['full body', '全身'],
  ['wide shot', '广角远景'],
  ['from above', '俯视角度'],
  ['from below', '仰视角度'],
  ['from side', '侧面视角'],
  ['from behind', '背面视角'],
  ['depth of field', '景深虚化'],
  ['portrait', '肖像特写'],
  ['pov', '第一人称视角'],

  // 服装 / 发饰等常见组合（词典没命中时也别出现「连衣裙ruff」这种半中半英）
  ['dress ruff', '连衣裙褶边'],
  ['frilled dress', '荷叶边连衣裙'],
  ['puffy short sleeves', '泡泡短袖'],
  ['puffy sleeves', '泡泡袖'],
  ['short sleeves', '短袖'],
  ['long sleeves', '长袖'],
  ['sleeveless', '无袖'],
  ['back bow', '背后蝴蝶结'],
  ['hair ribbon', '发带'],
  ['hair bow', '发饰蝴蝶结'],
  ['hair intakes', '发束'],
  ['see-through clothes', '半透明衣服'],
  ['wet clothes', '湿衣服'],
  ['alternate costume', '替换服装'],
  ['official alternate costume', '官方替换服装'],
  ['chinese clothes', '中式服装'],
  ['halloween costume', '万圣节服装'],
  ['ghost costume', '幽灵服装'],
  ['mummy costume', '木乃伊服装'],
  ['one eye closed', '闭一只眼'],
  ['holding wand', '拿着魔杖'],
  ['holding staff', '拿着法杖'],
  ['star-shaped pupils', '星形瞳孔'],
  ['symbol-shaped pupils', '符号形瞳孔'],
  ['two-tone eyes', '双色眼睛'],
  ['multicolored eyes', '多彩眼睛'],
  ['aqua hair', '水色头发'],
  ['pink bow', '粉色蝴蝶结'],
  ['white bow', '白色蝴蝶结'],
  ['striped bow', '条纹蝴蝶结'],
  ['pink bowtie', '粉色领结'],
  ['white bowtie', '白色领结'],
  ['pink ribbon', '粉色丝带'],
  ['white gloves', '白色手套'],
  ['pink dress', '粉色连衣裙'],
  ['short dress', '短连衣裙']
]);

// 常见作品/系列名翻译
const SERIES_DICT = new Map([
  ['arknights', '明日方舟'],
  ['blue archive', '碧蓝档案'],
  ['genshin impact', '原神'],
  ['honkai: star rail', '崩坏：星穹铁道'],
  ['honkai impact 3rd', '崩坏3'],
  ['honkai', '崩坏'],
  ['zenless zone zero', '绝区零'],
  ['wuthering waves', '鸣潮'],
  ['azur lane', '碧蓝航线'],
  ['fate/grand order', 'FGO/命运-冠位指定'],
  ['fate', 'Fate系列'],
  ['hololive', 'Hololive'],
  ['touhou', '东方Project'],
  ['vocaloid', 'Vocaloid'],
  ['umamusume', '赛马娘'],
  ['idolmaster', '偶像大师'],
  ['nikke', '胜利女神：妮姬'],
  ['girls\' frontline', '少女前线'],
  ['frieren', '葬送的芙莉莲'],
  ['chainsaw man', '电锯人'],
  ['cyberpunk', '赛博朋克'],
  ['original', '原创']
]);

// 常见角色名翻译
const CHAR_DICT = new Map([
  ['shu', '黍'],
  ['saria', '塞雷娅'],
  ['amiya', '阿米娅'],
  ['kal\'tsit', '凯尔希'],
  ['texas', '德克萨斯'],
  ['lappland', '拉普兰德'],
  ['skadi', '浊心斯卡蒂/斯卡蒂'],
  ['surtr', '史尔特尔'],
  ['mudrock', '泥岩'],
  ['wis\'adel', '维什戴尔'],
  ['w', 'W'],
  ['ch\'en', '陈'],
  ['ling', '令'],
  ['nian', '年'],
  ['dusk', '夕'],
  ['chongyue', '重岳'],
  ['muelsyse', '缪尔赛思'],
  ['virtuosa', '塑心'],
  ['logos', '逻各斯'],
  ['civilight eterna', '维娜/文明的存续'],
  ['hasumi', '羽川莲见'],
  ['yuuka', '早濑优香'],
  ['shiroko', '砂狼白子'],
  ['hina', '空崎日奈'],
  ['aris', '天童爱丽丝'],
  ['asuna', '一之濑明日奈'],
  ['karin', '角楯花凛'],
  ['kisaki', '龙华妃咲'],
  ['mika', '圣园未花'],
  ['furina', '芙宁娜'],
  ['raiden shogun', '雷电将军'],
  ['nahida', '纳西妲'],
  ['hu tao', '胡桃'],
  ['ganyu', '甘雨'],
  ['keqing', '刻晴'],
  ['yae miko', '八重神子'],
  ['navia', '娜维娅'],
  ['arlecchino', '阿蕾奇诺'],
  ['firefly', '流萤'],
  ['kafka', '卡夫卡'],
  ['silver wolf', '银狼'],
  ['acheron', '黄泉'],
  ['sparkle', '花火'],
  ['robin', '知更鸟'],
  ['feixiao', '飞霄'],
  ['jane doe', '简·杜'],
  ['ellen joe', '艾莲·乔'],
  ['burnice white', '柏妮思'],
  ['caesar king', '凯撒'],
  ['miyabi', '星见雅'],
  ['jinhsi', '今汐'],
  ['changli', '长离'],
  ['shorekeeper', '守岸人'],
  ['camellya', '椿'],
  ['hatsune miku', '初音未来']
]);

// 组合分词词典（用于短语/自然语言子句翻译）
const WORD_DICT = new Map([
  ['standing', '站立'], ['sitting', '坐着'], ['lying', '躺着'], ['walking', '行走'], ['running', '奔跑'],
  ['jumping', '跳跃'], ['kneeling', '跪着'], ['crouching', '蹲着'], ['leaning', '倚靠'], ['touching', '触摸'],
  ['holding', '拿着'], ['carrying', '抱着'], ['hugging', '拥抱'], ['looking', '看着'], ['smiling', '微笑'],
  ['reading', '阅读'], ['drinking', '喝'], ['eating', '吃'], ['sleeping', '熟睡'], ['resting', '休息'],
  ['reaching', '伸手'], ['pointing', '指向'], ['waving', '挥手'], ['turning', '转身'], ['floating', '漂浮'],
  ['next to', '在…旁'], ['in front of', '在…前'], ['behind', '在…后'], ['under', '在…下'], ['on', '在…上'],
  ['at', '朝向'], ['with', '带着'], ['and', '与'], ['in', '在…中'], ['by', '由/在…旁'], ['near', '靠近'],
  ['wooden', '木质'], ['bookshelf', '书架'], ['shelf', '架子'], ['floor', '地板'], ['ground', '地面'],
  ['wall', '墙壁'], ['window', '窗户'], ['door', '门'], ['table', '桌子'], ['desk', '书桌'],
  ['chair', '椅子'], ['bed', '床'], ['sofa', '沙发'], ['room', '房间'], ['library', '图书馆'],
  ['classroom', '教室'], ['street', '街道'], ['forest', '森林'], ['garden', '花园'], ['sky', '天空'],
  ['clouds', '云朵'], ['water', '水'], ['ocean', '海洋'], ['sea', '大海'], ['beach', '海滩'],
  ['rain', '雨'], ['snow', '雪'], ['wind', '风'], ['fire', '火焰'], ['ice', '冰'],
  ['screwdriver', '螺丝刀'], ['sword', '剑'], ['gun', '枪'], ['book', '书'], ['cup', '杯子'],
  ['phone', '手机'], ['umbrella', '雨伞'], ['flower', '花'], ['flowers', '花朵'], [' lantern', '灯笼'],
  ['warm', '温暖/温柔'], ['cool', '冷峻/清爽'], ['cold', '寒冷/冷色'], ['soft', '柔和'], ['hard', '硬朗'],
  ['gentle', '轻柔/温柔'], ['gently', '轻轻地'], ['quietly', '安静地'], ['slowly', '缓缓地'],
  ['understanding', '善解人意的'], ['thoughtful', '若有所思的'], ['pensive', '沉思的'],
  ['happy', '开心'], ['sad', '悲伤'], ['angry', '愤怒'], ['shy', '害羞'], ['embarrassed', '羞涩'],
  ['surprised', '惊讶'], ['serious', '严肃'], ['calm', '平静'], ['tender', '温柔'], ['sweet', '甜美'],
  ['smile', '微笑'], ['expression', '表情'], ['gaze', '目光'], ['eyes', '双眸'], ['face', '面容'],
  ['hair', '头发'], ['long', '长'], ['short', '短'], ['white', '白色'], ['black', '黑色'],
  ['red', '红色'], ['blue', '蓝色'], ['green', '绿色'], ['yellow', '黄色'], ['pink', '粉色'],
  ['purple', '紫色'], ['silver', '银色'], ['golden', '金色'], ['gold', '金色'], ['brown', '棕色'],
  ['grey', '灰色'], ['gray', '灰色'], ['orange', '橙色'], ['pale', '苍白/淡雅'], ['dark', '深暗/暗色'],
  ['bright', '明亮'], ['light', '光线/浅色'], ['lighting', '光照'], ['shadow', '阴影'], ['shadows', '阴影'],
  ['sunset', '夕阳'], ['sunrise', '日出'], ['moonlight', '月光'], ['sunlight', '阳光'], ['night', '夜晚'],
  ['color', '色彩'], ['colors', '色彩'], ['palette', '配色'], ['tone', '色调'], ['tones', '色调'],
  ['muted', '柔和低饱和'], ['vibrant', '鲜艳'], ['vivid', '生动'], ['pastel', '粉彩'],
  ['detailed', '精细'], ['intricate', '繁复精致'], ['delicate', '细腻'], ['fine', '精细'],
  ['sharp', '锐利'], ['blurry', '模糊'], ['clean', '干净'], ['smooth', '平滑'], ['rough', '粗糙'],
  ['realistic', '写实'], ['photorealistic', '照片级写实'], ['anime', '动漫'], ['illustration', '插画'],
  ['painting', '绘画'], ['digital', '数字'], ['oil', '油画'], ['watercolor', '水彩'], ['sketch', '速写'],
  ['skin', '肌肤'], ['texture', '纹理'], ['material', '材质'], ['metal', '金属'], ['silk', '丝绸'],
  ['leather', '皮革'], ['glass', '玻璃'], ['fabric', '布料'],
  ['background', '背景'], ['simple', '简单'], ['transparent', '透明'],
  ['girl', '女孩'], ['girls', '女孩'], ['boy', '男孩'], ['boys', '男孩'], ['woman', '女性'], ['man', '男性'],
  ['dress', '连衣裙'], ['skirt', '裙子'], ['shirt', '衬衫'], ['jacket', '外套'], ['coat', '大衣'],
  ['uniform', '制服'], ['kimono', '和服'], ['swimsuit', '泳装'], ['shoes', '鞋子'], ['boots', '靴子'],
  ['gloves', '手套'], ['hat', '帽子'], ['glasses', '眼镜'], ['ribbon', '丝带'],
  // 服装 / 发饰 / 五官的拆词补充：让 dress_ruff、puffy_short_sleeves 这类也能整词翻译。
  ['ruff', '褶边'], ['frill', '褶边'], ['frills', '褶边'], ['frilled', '荷叶边'], ['puffy', '泡泡'],
  ['sleeve', '袖'], ['sleeves', '袖'], ['petticoat', '衬裙'], ['bowtie', '领结'], ['bow', '蝴蝶结'],
  ['hairband', '发带'], ['headband', '发箍'], ['hairpin', '发夹'], ['hairclip', '发夹'],
  ['back', '背后'], ['striped', '条纹'], ['two-tone', '双色'], ['multicolored', '多彩'], ['aqua', '水色'],
  ['star', '星'], ['symbol', '符号'], ['shaped', '形'], ['pupils', '瞳孔'], ['eye', '眼睛'],
  ['costume', '服装'], ['clothes', '衣服'], ['wet', '湿'], ['see-through', '半透明'], ['alternate', '替换'],
  ['official', '官方'], ['chinese', '中式'], ['ghost', '幽灵'], ['halloween', '万圣节'], ['mummy', '木乃伊'],
  ['hanfu', '汉服'], ['koma', '格漫画'], ['comic', '漫画'], ['twintails', '双马尾'], ['ponytail', '马尾'],
  ['braid', '辫子'], ['bangs', '刘海'], ['ahoge', '呆毛'], ['necktie', '领带'], ['hair', '头发'],
  ['dress', '连衣裙'], ['shirt', '衬衫'], ['skirt', '裙子'], ['long', '长'], ['short', '短']
]);

// 常见中文到英文提示词反查
const ZH_TO_EN = new Map([
  ['细致的背景', 'detailed background'],
  ['精细背景', 'detailed background'],
  ['详细背景', 'detailed background'],
  ['简单背景', 'simple background'],
  ['纯白背景', 'white background'],
  ['透明背景', 'transparent background'],
  ['杰作', 'masterpiece'],
  ['最佳画质', 'best quality'],
  ['高画质', 'high quality'],
  ['极具美感', 'very aesthetic'],
  ['超高分辨率', 'absurdres'],
  ['精致细节', 'intricate details'],
  ['极致细节', 'extremely detailed'],
  ['写实肌肤', 'realistic skin'],
  ['次表面散射', 'subsurface scattering'],
  ['全局光照', 'global illumination'],
  ['环境光遮蔽', 'ambient occlusion'],
  ['光线追踪', 'ray tracing'],
  ['电影感布光', 'cinematic lighting'],
  ['逆光', 'backlight'],
  ['夕阳', 'sunset'],
  ['柔和夕阳光', 'soft sunset light'],
  ['冷色调', 'cool tones'],
  ['暖色调', 'warm tones'],
  ['暖色系配色', 'warm color palette'],
  ['低饱和度', 'low saturation'],
  ['干净的线稿', 'clean line art'],
  ['线稿', 'lineart'],
  ['数字绘画', 'digital painting'],
  ['厚涂', 'digital painting, painterly'],
  ['水彩', 'watercolor'],
  ['油画', 'oil painting'],
  ['赛璐璐', 'cel shading'],
  ['微笑', 'smile'],
  ['脸红', 'blush'],
  ['闭眼', 'closed eyes'],
  ['张嘴', 'open mouth'],
  ['看向观众', 'looking at viewer'],
  ['站立', 'standing'],
  ['坐姿', 'sitting'],
  ['全身', 'full body'],
  ['上半身', 'upper body'],
  ['特写', 'close-up'],
  ['景深', 'depth of field']
]);

function hasChinese(text: any): boolean {
  return /[\u4e00-\u9fff]/.test(String(text || ''));
}

// 单词级翻译：大词典优先（覆盖 5 万条 D站 tag），再走内置词典。
function dictZh(term: any, dict: any): string {
  const key = normalizeTextKey(term);
  if (!key) return '';
  if (dict && dict.get) {
    const hit = dict.get(key);
    if (hit && hit.zh) return hit.zh;
  }
  return EXACT_DICT.get(key) || CHAR_DICT.get(key) || SERIES_DICT.get(key) || WORD_DICT.get(key) || '';
}

// 将英文或中文词条翻译为中文说明（画师名或已有明确中文则返回简洁提示）
function translateTag(rawText: any, category: string = '', dict: any = null): any {
  const raw = String(rawText || '').trim();
  if (!raw) return '';

  // 如果本身就是中文词条，给出对应的英文提示词参考
  if (hasChinese(raw) && !/[a-zA-Z]{3,}/.test(raw)) {
    const en = translateToEn(raw, dict);
    return en ? `英: ${en}` : raw;
  }

  // 画师分类
  const artistClean = raw.replace(/^artist\s*[:：]\s*/i, '').trim();
  if (category === '画师' || category === '画师/2D' || category === '画师/油画' || /^artist\s*[:：]/i.test(raw)) {
    if (artistClean.toLowerCase() === 'artist collaboration') return '多画师合作';
    return `画师: ${artistClean}`;
  }

  const norm = normalizeTextKey(raw);
  // 用户导入的大词典（D站 tag）优先，命中就是最权威的译名
  if (dict) {
    const hit = dict.get ? dict.get(raw) : null;
    if (hit && hit.zh) return hit.zh;
  }
  if (EXACT_DICT.has(norm)) return EXACT_DICT.get(norm);
  if (EXACT_DICT.has(raw.toLowerCase())) return EXACT_DICT.get(raw.toLowerCase());

  // `<name> style` 画风
  const styleMatch = norm.match(/^(.+?)\s+style$/);
  if (styleMatch) {
    const prefix = styleMatch[1].trim();
    const prefixZh = dictZh(prefix, dict) || prefix;
    return `${prefixZh} 风格`;
  }

  // `name (series)` 角色与作品格式
  const charSeries = norm.match(/^([a-z0-9_' .-]+?)\s*\(([^()]+)\)$/);
  if (charSeries) {
    const namePart = charSeries[1].trim();
    const seriesPart = charSeries[2].trim();
    if (seriesPart === 'medium') {
      const mZh = WORD_DICT.get(namePart) || EXACT_DICT.get(namePart) || namePart;
      return `${mZh}(媒介)`;
    }
    const charZh = dictZh(namePart, dict) || namePart;
    const seriesZh = dictZh(seriesPart, dict) || seriesPart;
    return `${charZh} (${seriesZh})`;
  }

  // 含逗号的复合词条（如 `photorealistic, painting (medium)`）
  if (raw.includes(',')) {
    const subParts = raw.split(',').map(s => translateTag(s.trim(), category, dict)).filter(Boolean);
    if (subParts.length) return subParts.join('，');
  }

  // 自然语言短语组合翻译
  // 例如: `saria sitting on floor holding screwdriver` / `standing next to wooden bookshelf`
  let working = norm;
  const multiPhrases = [
    ['next to', '在…旁'],
    ['in front of', '在…前'],
    ['sitting on floor', '坐在地板上'],
    ['sitting on', '坐在'],
    ['standing next to', '站在…旁'],
    ['looking at viewer', '看向观众'],
    ['looking at', '注视着'],
    ['looking back', '回头看'],
    ['looking up', '抬头看'],
    ['looking down', '低头看'],
    ['color palette', '配色'],
    ['line art', '线稿'],
    [' sunset light', '夕阳光线'],
    ['wooden bookshelf', '木制书架'],
    ['wooden shelf', '木架'],
    ['warm and understanding', '温柔善解人意的']
  ];
  for (const [enP, zhP] of multiPhrases) {
    if (working.includes(enP)) working = working.replaceAll(enP, ` ${zhP} `);
  }

  const tokens = working.split(/\s+/).filter(Boolean);
  let translatedCount = hasChinese(working) ? 1 : 0;
  const outTokens = tokens.map(tok => {
    if (hasChinese(tok)) return tok;
    const clean = tok.replace(/^[().,]+|[().,]+$/g, '');
    if (!clean) return tok;
    const known = dictZh(clean, dict);
    if (known) { translatedCount++; return known; }
    if (/^\d+girls$/i.test(clean)) { translatedCount++; return `${parseInt(clean, 10)}个女孩`; }
    if (/^\d+boys$/i.test(clean)) { translatedCount++; return `${parseInt(clean, 10)}个男孩`; }
    if (/^\d+koma$/i.test(clean)) { translatedCount++; return `${parseInt(clean, 10)}格漫画`; }
    if (/^year\s*20\d\d$/i.test(clean)) { translatedCount++; return `${clean.slice(-4)}年`; }
    if (clean === 'the' || clean === 'a' || clean === 'an') return '';
    return tok;
  }).filter(Boolean);

  if (translatedCount > 0) {
    return outTokens.join(' ').replace(/\s*([\u4e00-\u9fff…]+)\s*/g, '$1').trim();
  }
  return '';
}

function translateToEn(zhText: any, dict: any = null): any {
  const t = String(zhText || '').trim();
  if (!t) return '';
  if (dict && dict.toEn) {
    const en = dict.toEn(t);
    if (en) return en;
  }
  if (ZH_TO_EN.has(t)) return ZH_TO_EN.get(t);
  for (const [en, zh] of EXACT_DICT.entries()) {
    if (zh === t) return en;
  }
  return '';
}

function normalizeSection(name: any): string | null {
  const key = String(name || '').trim().replace(/^[:：]+|[:：]+$/g, '').trim();
  if (!key) return null;
  return SECTION_MAP.get(key.toLowerCase()) || SECTION_MAP.get(key) || null;
}

// 兼容不同输入法/来源的标点：全角逗号、顿号、小逗号、句号、分号都当顶层分隔符；各类加粗/全角括号参与嵌套计数。
const SEPARATORS = new Set([',', '\n', '\r', '\uFF0C', '\u3001', '\uFE50', '\uFE51', '\uFE10', '\uFE11', '\u3002', ';', '\uFF1B']);
const OPENER = '({[<＜〈（｛［【〔';
const CLOSER = ')}]>＞〉）｝］】〕';
const BULLET_RE = /^(?:[-*•·]\s+|\d+[.)]\s+)/;
const NEGATIVE_RE = /^(?:negative prompt|negative ?prompts?|负面提示词|反向提示词|负面)\s*[:：]?\s*(.*)$/i;
const INLINE_SECTION_RE = /^(画师串|画师\/2d|画师\/油画|画师|油画|质量词|质量标签|画质|质量|画风|风格|肌肤与材质|肌肤|材质|皮肤|光影与材质|光影|光照|光线|色彩|颜色|色调|配色|构图与场景|背景|场景|人物与角色|外貌和身体|人物|角色|动作与姿势|动作姿势|动作|姿势|服装|衣着|衣服|表情|神态|构图与镜头|构图|镜头|视角|其他)\s*[:：]\s*(.*)$/i;

// 按顶层逗号/换行拆分；保留空行标记以便重置行内段落前缀。
function splitTopLevelWithMeta(input: any): any[] {
  const text = String(input == null ? '' : input).replace(/：：/g, '::');
  const out: { raw: string; paraBreak: boolean }[] = [];
  let buf = '';
  let depth = 0;
  let newlines = 0;
  let pendingBreak = false;
  const push = (): void => {
    const cleaned = buf.trim().replace(BULLET_RE, '').replace(/^[。；;，,、]+|[。；;，,、]+$/g, '').trim();
    if (cleaned) { out.push({ raw: cleaned, paraBreak: pendingBreak }); pendingBreak = false; }
    buf = '';
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\' && i + 1 < text.length) { buf += c + text[i + 1]; i++; newlines = 0; continue; }
    if (OPENER.includes(c)) { depth++; buf += c; newlines = 0; continue; }
    if (CLOSER.includes(c)) { depth = Math.max(0, depth - 1); buf += c; newlines = 0; continue; }
    if (depth === 0 && c === ':' && text[i + 1] === ':') {
      const close = text.indexOf('::', i + 2);
      if (close > i + 1) { buf += text.slice(i, close + 2); i = close + 1; newlines = 0; continue; }
      buf += '::'; i++; newlines = 0; continue;
    }
    if (depth === 0 && SEPARATORS.has(c)) {
      if (c === '\n') { newlines++; if (newlines >= 2) pendingBreak = true; }
      else if (c !== '\r') newlines = 0;
      push();
      continue;
    }
    newlines = 0;
    buf += c;
  }
  push();
  return out;
}

function splitTopLevel(input: any): string[] {
  return splitTopLevelWithMeta(input).map(x => x.raw);
}

// 支持正负小数权重，例如 `-2::artist collaboration::`、`1.3::artist:betannobeet::`
const WEIGHT_RE = /^([-+]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+))\s*::\s*([\s\S]*?)\s*::$/;
const ARTIST_PREFIX_RE = /^artist\s*[:：]\s*([\s\S]+)$/i;

function parseToken(raw: any): any {
  let section = '';
  let sectionScope = 'block'; // 'block' (<画师>) 或 'line' (质量词:)
  let text = String(raw || '').trim().replace(/^[。；;]+|[。；;]+$/g, '').trim();
  // 半角/全角尖括号都当段落标记，比如 <画风> ＜画风与基础风格＞ 〈光影〉。
  const takeMarker = (): boolean => {
    const match = text.match(/^[<＜〈]\s*([^<>＜＞〈〉]{1,24})\s*[>＞〉]\s*/);
    if (!match) return false;
    if (!section) { section = match[1].trim(); sectionScope = 'block'; }
    text = text.slice(match[0].length).trim();
    return true;
  };
  let guard = 0;
  while (guard++ < 4 && takeMarker()) {}
  const inlineMatch = !section && text.match(INLINE_SECTION_RE);
  if (inlineMatch) {
    section = inlineMatch[1].trim();
    sectionScope = 'line';
    text = inlineMatch[2].trim();
  }
  if (!text) return { raw, text: '', weight: 1, section, sectionScope, marker: true };
  let weight = 1;
  const wm = text.match(WEIGHT_RE);
  if (wm) {
    weight = Number(wm[1]);
    text = wm[2].trim();
  } else if (text.startsWith('::') && text.endsWith('::') && text.length > 4) {
    text = text.slice(2, -2).trim();
  }
  const num = Number.isFinite(weight) ? weight : 1;
  const clampedWeight = Math.min(10, Math.max(-10, Math.round(num * 100) / 100));
  // 权重块里也可能包着段落标记（1::＜画风＞ nsfw::），剥掉后只留下真正的 tag。
  guard = 0;
  while (guard++ < 4 && takeMarker()) {}
  if (!text) return { raw, text: '', weight: clampedWeight, section, sectionScope, marker: true };

  // 检测 `artist:xxx` 前缀
  let artistName = '';
  const am = text.match(ARTIST_PREFIX_RE);
  if (am) {
    artistName = am[1].trim();
  }

  return {
    raw,
    text: artistName || text,
    rawText: text,
    isArtistPrefix: Boolean(artistName),
    weight: clampedWeight,
    section,
    sectionScope,
    marker: false
  };
}

function isCharacterSeriesPattern(normText: string): boolean {
  const m = normText.match(/^([a-z0-9_' .-]{2,40})\s*\(([a-z0-9_' .:/-]{2,40})\)$/);
  if (!m) return false;
  const namePart = m[1].trim();
  const paren = m[2].trim();
  if (NON_CHAR_PARENS.has(paren)) return false;
  if (/\d/.test(paren) || /\d/.test(namePart)) return false; // toma_(toma50) 这类是画师名
  if (SERIES_DICT.has(paren) || CHAR_DICT.has(namePart)) return true;
  return true;
}

function keywordCategory(text: any, context: any = {}): any {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const norm = normalizeTextKey(raw);

  // 1. 显式 artist: 前缀
  if (/^artist\s*[:：]/i.test(raw)) return '画师/2D';

  // 2. 匹配用户现有词库（如画师/2D、画师/油画、其他分类中已存在的词条）
  if (context.libraryMap) {
    const hit = context.libraryMap.get(norm) || context.libraryMap.get(raw.toLowerCase());
    if (hit) return hit;
  }

  // 3. 评分匹配关键词规则（同时匹配原文小写与下划线转空格版本）
  let best: any = null;
  for (const rule of RULES) {
    let score = 0;
    for (const word of rule.words) {
      const wNorm = word.toLowerCase();
      if (norm.includes(wNorm) || raw.toLowerCase().includes(wNorm)) {
        score += word.length;
      }
    }
    if (score > 0 && (!best || score > best.score)) best = { cat: rule.cat, score };
  }
  if (best) return best.cat;

  // 4. 大词典自带分类（覆盖比关键词规则广）；只在规则没命中时才用，避免盖掉更精确的画风/光影判断
  if (context.dict) {
    const hit = context.dict.get ? context.dict.get(raw) : null;
    if (hit && hit.cat) return hit.cat;
  }

  // 5. `角色名 (作品名)` 模式识别（如 `shu (arknights)`）
  if (isCharacterSeriesPattern(norm)) return '人物与角色';

  // 6. 上下文已出现的角色名
  if (context.knownChars && context.knownChars.size) {
    for (const ch of context.knownChars) {
      if (norm === ch || norm.startsWith(`${ch} `)) return '人物与角色';
    }
  }

  return null;
}

function classify(entry: any, context: any = {}): any {
  if (entry && entry.isArtistPrefix) {
    if (context.libraryMap) {
      const hit = context.libraryMap.get(normalizeTextKey(entry.text));
      if (hit && hit.startsWith('画师/')) return hit;
    }
    return '画师/2D';
  }
  return normalizeSection(entry.section) || keywordCategory(entry.rawText || entry.text, context);
}

function buildLibraryMap(groups: any): Map<string, string> {
  const map = new Map<string, string>();
  if (!groups || typeof groups !== 'object') return map;
  for (const [groupName, groupData] of Object.entries(groups)) {
    if (!groupData || !Array.isArray((groupData as any).tags) || groupName === MERGE_STRING || groupName === '画师') continue;
    for (const tag of (groupData as any).tags) {
      const t = String(tag && tag.text || '').trim();
      if (!t) continue;
      const k1 = t.toLowerCase();
      const k2 = normalizeTextKey(t);
      if (!map.has(k1)) map.set(k1, groupName);
      if (!map.has(k2)) map.set(k2, groupName);
    }
  }
  return map;
}

function parsePrompt(input: any, groups: any = null, dict: any = null): any {
  const entries: any[] = [];
  let markers = 0;
  let currentSection = '';
  let currentSectionScope = 'block';
  let negative = false;
  const libraryMap = buildLibraryMap(groups);
  const knownChars = new Set<string>();

  const rawTokens = splitTopLevelWithMeta(input);
  // 第一遍收集明确的角色名 `xxx (series)`
  for (const { raw } of rawTokens) {
    const norm = normalizeTextKey(raw);
    const m = norm.match(/^([a-z0-9_' .-]{2,30})\s*\(([a-z0-9_' .:/-]{2,30})\)$/);
    if (m && (SERIES_DICT.has(m[2].trim()) || CHAR_DICT.has(m[1].trim()))) {
      knownChars.add(m[1].trim());
    }
  }

  const context = { libraryMap, knownChars, dict };

  for (const { raw, paraBreak } of rawTokens) {
    if (paraBreak && currentSectionScope === 'line') {
      currentSection = '';
    }
    const negativeHeader = raw.match(NEGATIVE_RE);
    if (negativeHeader) {
      negative = true; markers++;
      const rest = negativeHeader[1].trim();
      if (rest) {
        const item = parseToken(rest);
        if (item.text) {
          item.section = '';
          item.negative = true;
          item.suggested = null;
          item.zh = translateTag(item.rawText || item.text, '', dict);
          entries.push(item);
        }
      }
      continue;
    }
    const entry = parseToken(raw);
    if (entry.marker) {
      markers++;
      if (entry.section) {
        currentSection = entry.section;
        currentSectionScope = entry.sectionScope || 'block';
        negative = false;
      }
      continue;
    }
    if (!entry.text) continue;
    if (entry.section) {
      currentSection = entry.section;
      currentSectionScope = entry.sectionScope || 'block';
      negative = false;
    } else if (currentSection) {
      entry.section = currentSection;
      entry.sectionScope = currentSectionScope;
    }
    entry.negative = negative;
    if (negative) {
      entry.suggested = null;
    } else if (entry.isArtistPrefix) {
      const libHit = libraryMap.get(normalizeTextKey(entry.text));
      entry.suggested = (libHit && libHit.startsWith('画师/')) ? libHit : '画师/2D';
    } else {
      const sectionCat = normalizeSection(entry.section);
      const keywordCat = keywordCategory(entry.rawText || entry.text, context);
      // 行内前缀（如 `质量词:`）仅在当前词没有更明确的其它分类关键词、或关键词本身也是画质时生效；否则优先真实关键词语义
      if (entry.sectionScope === 'line' && sectionCat && keywordCat && keywordCat !== sectionCat) {
        entry.suggested = keywordCat;
        entry.alt = sectionCat;
      } else {
        entry.suggested = sectionCat || keywordCat;
        if (sectionCat && keywordCat && keywordCat !== sectionCat) entry.alt = keywordCat;
      }
    }
    entry.zh = translateTag(entry.rawText || entry.text, entry.suggested || '', dict);
    if (hasChinese(entry.text) && !/[a-zA-Z]{3,}/.test(entry.text)) {
      entry.enSuggestion = translateToEn(entry.text, dict);
    }
    entries.push(entry);
  }
  const counts: Record<string, number> = {};
  let unmatched = 0;
  for (const e of entries) {
    if (e.suggested) counts[e.suggested] = (counts[e.suggested] || 0) + 1;
    else unmatched++;
  }
  return { entries, stats: { total: entries.length, markers, unmatched, counts } };
}

export {
  CATEGORY_TREE,
  CATEGORY_KEYS,
  DEFAULT_SECTIONS,
  MERGE_STRING,
  SECTION_MARKER_RE,
  isSectionMarker,
  parsePrompt,
  splitTopLevel,
  parseToken,
  classify,
  keywordCategory,
  normalizeSection,
  translateTag,
  translateToEn,
  normalizeTextKey
};
