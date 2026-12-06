import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { smartFetch } from './httpClient';
import type {
  DetectedGameItem,
  EnginePreset,
  GameConfig,
  PosterSearchResult,
} from '../../shared/types';

export interface KnownGameMeta {
  steamAppId: string;
  name: string;
  aliases: string[];
  engine: EnginePreset;
  modSubdir: string;
  thunderstoreCommunity?: string;
  nexusDomain?: string;
}

export function getSteamHeroUrl(appId: string): string {
  return `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/library_hero.jpg`;
}

export function getSteamHeaderUrl(appId: string): string {
  return `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/header.jpg`;
}

export const KNOWN_GAMES_DB: KnownGameMeta[] = [
  {
    steamAppId: '1966720',
    name: 'Lethal Company',
    aliases: ['lethal company', '致命公司'],
    engine: 'bepinex',
    modSubdir: 'BepInEx/plugins',
    thunderstoreCommunity: 'lethal-company',
    nexusDomain: 'lethalcompany',
  },
  {
    steamAppId: '892970',
    name: 'Valheim',
    aliases: ['valheim', '英灵神殿'],
    engine: 'bepinex',
    modSubdir: 'BepInEx/plugins',
    thunderstoreCommunity: 'valheim',
    nexusDomain: 'valheim',
  },
  {
    steamAppId: '1716740',
    name: 'Starfield',
    aliases: ['starfield', '星空'],
    engine: 'bethesda',
    modSubdir: 'Data',
    nexusDomain: 'starfield',
  },
  {
    steamAppId: '1623730',
    name: 'Palworld',
    aliases: ['palworld', '幻兽帕鲁', '帕鲁'],
    engine: 'unreal',
    modSubdir: 'Pal/Content/Paks/~mods',
    thunderstoreCommunity: 'palworld',
    nexusDomain: 'palworld',
  },
  {
    steamAppId: '2358720',
    name: 'Black Myth: Wukong',
    aliases: ['black myth: wukong', 'black myth wukong', '黑神话：悟空', '黑神话悟空', '黑神话', '悟空'],
    engine: 'unreal',
    modSubdir: 'b1/Content/Paks/~mods',
    nexusDomain: 'blackmythwukong',
  },
  {
    steamAppId: '1091500',
    name: 'Cyberpunk 2077',
    aliases: ['cyberpunk 2077', 'cyberpunk', '赛博朋克 2077', '赛博朋克2077', '2077'],
    engine: 'universal',
    modSubdir: 'archive/pc/mod',
    nexusDomain: 'cyberpunk2077',
  },
  {
    steamAppId: '413150',
    name: 'Stardew Valley',
    aliases: ['stardew valley', '星露谷物语', '星露谷'],
    engine: 'universal',
    modSubdir: 'Mods',
    nexusDomain: 'stardewvalley',
  },
  {
    steamAppId: '632360',
    name: 'Risk of Rain 2',
    aliases: ['risk of rain 2', 'ror2', '雨中冒险2', '雨中冒险 2'],
    engine: 'bepinex',
    modSubdir: 'BepInEx/plugins',
    thunderstoreCommunity: 'riskofrain2',
    nexusDomain: 'riskofrain2',
  },
  {
    steamAppId: '1245620',
    name: 'ELDEN RING',
    aliases: ['elden ring', '艾尔登法环', '老头环'],
    engine: 'universal',
    modSubdir: 'Game/mods',
    nexusDomain: 'eldenring',
  },
  {
    steamAppId: '1086940',
    name: "Baldur's Gate 3",
    aliases: ["baldur's gate 3", 'baldurs gate 3', 'bg3', '博德之门3', '博德之门 3'],
    engine: 'universal',
    modSubdir: 'Mods',
    nexusDomain: 'baldursgate3',
  },
  {
    steamAppId: '489830',
    name: 'The Elder Scrolls V: Skyrim Special Edition',
    aliases: ['skyrim', 'skyrim special edition', '上古卷轴5', '老滚5', '天际'],
    engine: 'bethesda',
    modSubdir: 'Data',
    nexusDomain: 'skyrimspecialedition',
  },
  {
    steamAppId: '377160',
    name: 'Fallout 4',
    aliases: ['fallout 4', '辐射4', '辐射 4'],
    engine: 'bethesda',
    modSubdir: 'Data',
    nexusDomain: 'fallout4',
  },
  {
    steamAppId: '292030',
    name: 'The Witcher 3: Wild Hunt',
    aliases: ['witcher 3', 'the witcher 3', '巫师3', '巫师 3'],
    engine: 'universal',
    modSubdir: 'mods',
    nexusDomain: 'witcher3',
  },
  {
    steamAppId: '582010',
    name: 'Monster Hunter: World',
    aliases: ['monster hunter world', 'monster hunter: world', 'mhw', '怪物猎人世界', '怪物猎人：世界'],
    engine: 'universal',
    modSubdir: 'nativePC',
    nexusDomain: 'monsterhunterworld',
  },
  {
    steamAppId: '1446780',
    name: 'MONSTER HUNTER RISE',
    aliases: ['monster hunter rise', 'mhr', '怪物猎人崛起', '怪物猎人：崛起'],
    engine: 're-engine',
    modSubdir: 'natives',
    nexusDomain: 'monsterhunterrise',
  },
  {
    steamAppId: '2246340',
    name: 'Monster Hunter Wilds',
    aliases: ['monster hunter wilds', 'mhwilds', '怪物猎人荒野', '怪物猎人：荒野'],
    engine: 're-engine',
    modSubdir: 'natives',
    nexusDomain: 'monsterhunterwilds',
  },
  {
    steamAppId: '2050650',
    name: 'Resident Evil 4',
    aliases: ['resident evil 4', 're4', '生化危机4', '生化危机 4'],
    engine: 're-engine',
    modSubdir: 'natives',
    nexusDomain: 'residentevil42023',
  },
  {
    steamAppId: '883710',
    name: 'Resident Evil 2',
    aliases: ['resident evil 2', 're2', '生化危机2'],
    engine: 're-engine',
    modSubdir: 'natives',
    nexusDomain: 'residentevil22019',
  },
  {
    steamAppId: '814380',
    name: 'Sekiro: Shadows Die Twice',
    aliases: ['sekiro', '只狼'],
    engine: 'universal',
    modSubdir: 'mods',
    nexusDomain: 'sekiro',
  },
  {
    steamAppId: '2881650',
    name: 'Content Warning',
    aliases: ['content warning', '内容警告'],
    engine: 'bepinex',
    modSubdir: 'BepInEx/plugins',
    thunderstoreCommunity: 'content-warning',
  },
  {
    steamAppId: '1604030',
    name: 'V Rising',
    aliases: ['v rising', '夜族崛起'],
    engine: 'bepinex',
    modSubdir: 'BepInEx/plugins',
    thunderstoreCommunity: 'v-rising',
    nexusDomain: 'vrising',
  },
  {
    steamAppId: '264710',
    name: 'Subnautica',
    aliases: ['subnautica', '深海迷航'],
    engine: 'bepinex',
    modSubdir: 'BepInEx/plugins',
    thunderstoreCommunity: 'subnautica',
    nexusDomain: 'subnautica',
  },
  {
    steamAppId: '294100',
    name: 'RimWorld',
    aliases: ['rimworld', '环世界', '边缘世界'],
    engine: 'universal',
    modSubdir: 'Mods',
    nexusDomain: 'rimworld',
  },
  {
    steamAppId: '105600',
    name: 'Terraria',
    aliases: ['terraria', '泰拉瑞亚'],
    engine: 'universal',
    modSubdir: 'Mods',
    nexusDomain: 'terraria',
  },
  {
    steamAppId: '367520',
    name: 'Hollow Knight',
    aliases: ['hollow knight', '空洞骑士'],
    engine: 'universal',
    modSubdir: 'hollow_knight_Data/Managed/Mods',
    nexusDomain: 'hollowknight',
  },
  {
    steamAppId: '990080',
    name: 'Hogwarts Legacy',
    aliases: ['hogwarts legacy', '霍格沃茨之遗'],
    engine: 'unreal',
    modSubdir: 'Phoenix/Content/Paks/~mods',
    nexusDomain: 'hogwartslegacy',
  },
  {
    steamAppId: '1174180',
    name: 'Red Dead Redemption 2',
    aliases: ['red dead redemption 2', 'rdr2', '荒野大镖客2', '大镖客2'],
    engine: 'universal',
    modSubdir: 'lml',
    nexusDomain: 'reddeadredemption2',
  },
  {
    steamAppId: '271590',
    name: 'Grand Theft Auto V',
    aliases: ['grand theft auto v', 'gta v', 'gta5', '侠盗猎车手5'],
    engine: 'universal',
    modSubdir: 'mods',
    nexusDomain: 'gta5',
  },
  {
    steamAppId: '1366540',
    name: 'Dyson Sphere Program',
    aliases: ['dyson sphere program', 'dsp', '戴森球计划'],
    engine: 'bepinex',
    modSubdir: 'BepInEx/plugins',
    thunderstoreCommunity: 'dyson-sphere-program',
  },
  {
    steamAppId: '261550',
    name: 'Mount & Blade II: Bannerlord',
    aliases: ['bannerlord', 'mount & blade ii', '骑马与砍杀2', '骑砍2'],
    engine: 'universal',
    modSubdir: 'Modules',
    nexusDomain: 'mountandblade2bannerlord',
  },
  {
    steamAppId: '1144200',
    name: 'Ready or Not',
    aliases: ['ready or not', '严阵以待'],
    engine: 'unreal',
    modSubdir: 'ReadyOrNot/Content/Paks/~mods',
    nexusDomain: 'readyornot',
  },
  {
    steamAppId: '548430',
    name: 'Deep Rock Galactic',
    aliases: ['deep rock galactic', 'drg', '深岩银河'],
    engine: 'unreal',
    modSubdir: 'FSD/Content/Paks/~mods',
    nexusDomain: 'deeprockgalactic',
  },
  {
    steamAppId: '553850',
    name: 'HELLDIVERS 2',
    aliases: ['helldivers 2', '绝地潜兵2'],
    engine: 'universal',
    modSubdir: 'data',
    nexusDomain: 'helldivers2',
  },
  {
    steamAppId: '322330',
    name: "Don't Starve Together",
    aliases: ["don't starve together", 'dst', '饥荒联机版', '饥荒'],
    engine: 'universal',
    modSubdir: 'mods',
  },
  {
    steamAppId: '108600',
    name: 'Project Zomboid',
    aliases: ['project zomboid', '僵尸毁灭工程'],
    engine: 'universal',
    modSubdir: 'mods',
    nexusDomain: 'projectzomboid',
  },
  {
    steamAppId: '3241660',
    name: 'R.E.P.O.',
    aliases: ['r.e.p.o.', 'repo'],
    engine: 'bepinex',
    modSubdir: 'BepInEx/plugins',
    thunderstoreCommunity: 'repo',
  },
  {
    steamAppId: '2074920',
    name: 'The First Descendant',
    aliases: ['the first descendant', '第一后裔'],
    engine: 'unreal',
    modSubdir: 'M1/Content/Paks/~mods',
    nexusDomain: 'thefirstdescendant',
  },
  {
    steamAppId: '2507950',
    name: 'Delta Force',
    aliases: ['delta force', '三角洲行动'],
    engine: 'unreal',
    modSubdir: 'Game/Content/Paks/~mods',
  },
  {
    steamAppId: '1888160',
    name: 'ARMORED CORE VI FIRES OF RUBICON',
    aliases: ['armored core vi', 'armored core 6', '装甲核心6'],
    engine: 'universal',
    modSubdir: 'Game/mods',
    nexusDomain: 'armoredcore6firesofrubicon',
  },
  {
    steamAppId: '374320',
    name: 'DARK SOULS III',
    aliases: ['dark souls iii', 'dark souls 3', '黑暗之魂3', '黑魂3'],
    engine: 'universal',
    modSubdir: 'Game/mod',
    nexusDomain: 'darksouls3',
  },
  {
    steamAppId: '2669320',
    name: 'EA SPORTS FC 25',
    aliases: ['fc 25', 'ea sports fc 25'],
    engine: 'universal',
    modSubdir: 'Mods',
  },
  {
    steamAppId: '3489700',
    name: 'Stellar Blade',
    aliases: ['stellar blade', '剑星', '星刃'],
    engine: 'unreal',
    modSubdir: 'SB/Content/Paks/~mods',
    nexusDomain: 'stellarblade',
  },
  {
    steamAppId: '3404260',
    name: 'Dead as Disco',
    aliases: ['dead as disco', 'deadasdisco'],
    engine: 'unreal',
    modSubdir: 'Pagoda/Content/Paks/~mods',
    nexusDomain: 'deadasdisco',
  },
  {
    steamAppId: '1468810',
    name: '鬼谷八荒 Tale of Immortal',
    aliases: ['tale of immortal', '鬼谷八荒'],
    engine: 'universal',
    modSubdir: 'Mods',
    nexusDomain: 'taleofimmortal',
  },
  {
    steamAppId: '838350',
    name: '太吾绘卷 The Scroll Of Taiwu',
    aliases: ['the scroll of taiwu', 'taiwu', '太吾绘卷'],
    engine: 'universal',
    modSubdir: 'Mod',
    nexusDomain: 'thescrolloftaiwu',
  },
  {
    steamAppId: '1189490',
    name: '觅长生',
    aliases: ['mi chang sheng', '觅长生'],
    engine: 'bepinex',
    modSubdir: 'BepInEx/plugins',
  },
  {
    steamAppId: '1296830',
    name: '暖雪 Warm Snow',
    aliases: ['warm snow', '暖雪'],
    engine: 'bepinex',
    modSubdir: 'BepInEx/plugins',
  },
  {
    steamAppId: '1876890',
    name: '逸剑风云决 Wandering Sword',
    aliases: ['wandering sword', '逸剑风云决'],
    engine: 'unreal',
    modSubdir: 'Wandering_Sword/Content/Paks/~mods',
  },
  {
    steamAppId: '1948980',
    name: "大侠立志传 Hero's Adventure",
    aliases: ["hero's adventure", '大侠立志传'],
    engine: 'bepinex',
    modSubdir: 'BepInEx/plugins',
    nexusDomain: 'herosadventure',
  },
  {
    steamAppId: '2001120',
    name: 'Split Fiction',
    aliases: ['split fiction', '双影奇境', '幻裂奇境'],
    engine: 'unreal',
    modSubdir: 'Split/Content/Paks/~mods',
    nexusDomain: 'splitfiction',
  },
  {
    steamAppId: '1426210',
    name: 'It Takes Two',
    aliases: ['it takes two', '双人成行'],
    engine: 'unreal',
    modSubdir: 'Nuts/Content/Paks/~mods',
    nexusDomain: 'ittakestwo',
  },
  {
    steamAppId: '1593500',
    name: 'God of War',
    aliases: ['god of war', '战神', '战神4'],
    engine: 'universal',
    modSubdir: 'exec',
    nexusDomain: 'godofwar',
  },
  {
    steamAppId: '2322010',
    name: 'God of War Ragnarök',
    aliases: ['god of war ragnarok', '战神诸神黄昏', '战神5'],
    engine: 'universal',
    modSubdir: 'Mods',
    nexusDomain: 'godofwarragnarok',
  },
  {
    steamAppId: '2215430',
    name: 'Ghost of Tsushima DIRECTOR\'S CUT',
    aliases: ['ghost of tsushima', '对马岛之魂'],
    engine: 'universal',
    modSubdir: 'Mods',
    nexusDomain: 'ghostoftsushima',
  },
  {
    steamAppId: '1817070',
    name: "Marvel's Spider-Man Remastered",
    aliases: ['spider-man', 'spiderman', '漫威蜘蛛侠', '蜘蛛侠'],
    engine: 'universal',
    modSubdir: 'asset_archive',
    nexusDomain: 'marvelsspidermanremastered',
  },
  {
    steamAppId: '1888930',
    name: 'The Last of Us Part I',
    aliases: ['the last of us', 'the last of us part i', '最后的生还者', '美末'],
    engine: 'universal',
    modSubdir: 'Mods',
    nexusDomain: 'thelastofuspart1',
  },
  {
    steamAppId: '2277560',
    name: 'WUCHANG: Fallen Feathers',
    aliases: ['wuchang', '明末', '明末渊虚之羽', '明末：渊虚之羽'],
    engine: 'unreal',
    modSubdir: 'Project_Plague/Content/Paks/~mods',
    nexusDomain: 'wuchangfallenfeathers',
  },
  {
    steamAppId: '646570',
    name: 'Slay the Spire',
    aliases: ['slay the spire', '杀戮尖塔'],
    engine: 'universal',
    modSubdir: 'mods',
  },
  {
    steamAppId: '1145360',
    name: 'Hades',
    aliases: ['hades', '哈迪斯', '黑帝斯'],
    engine: 'universal',
    modSubdir: 'Content/Mods',
    nexusDomain: 'hades',
  },
  {
    steamAppId: '1145350',
    name: 'Hades II',
    aliases: ['hades ii', 'hades 2', '哈迪斯2'],
    engine: 'universal',
    modSubdir: 'Content/Mods',
    nexusDomain: 'hades2',
  },
  {
    steamAppId: '2379780',
    name: 'Balatro',
    aliases: ['balatro', '小丑牌'],
    engine: 'universal',
    modSubdir: 'Mods',
    nexusDomain: 'balatro',
  },
  {
    steamAppId: '1942280',
    name: 'Brotato',
    aliases: ['brotato', '土豆兄弟'],
    engine: 'universal',
    modSubdir: 'mods',
    nexusDomain: 'brotato',
  },
  {
    steamAppId: '1868140',
    name: 'DAVE THE DIVER',
    aliases: ['dave the diver', '潜水员戴夫'],
    engine: 'bepinex',
    modSubdir: 'BepInEx/plugins',
    nexusDomain: 'davethediver',
  },
  {
    steamAppId: '289070',
    name: 'Sid Meier\'s Civilization VI',
    aliases: ['civilization vi', 'civ 6', '文明6', '文明 6'],
    engine: 'universal',
    modSubdir: 'Mods',
  },
  {
    steamAppId: '281990',
    name: 'Stellaris',
    aliases: ['stellaris', '群星'],
    engine: 'universal',
    modSubdir: 'mod',
  },
  {
    steamAppId: '275850',
    name: "No Man's Sky",
    aliases: ["no man's sky", '无人深空'],
    engine: 'universal',
    modSubdir: 'GAMEDATA/PCBANKS/MODS',
    nexusDomain: 'nomanssky',
  },
  {
    steamAppId: '1326470',
    name: 'Sons Of The Forest',
    aliases: ['sons of the forest', '森林之子'],
    engine: 'universal',
    modSubdir: 'Mods',
    nexusDomain: 'sonsoftheforest',
  },
  {
    steamAppId: '1203220',
    name: 'NARAKA: BLADEPOINT',
    aliases: ['naraka', '永劫无间'],
    engine: 'universal',
    modSubdir: 'Mods',
  },
  {
    steamAppId: '524220',
    name: 'NieR:Automata',
    aliases: ['nier automata', 'nier:automata', '尼尔机械纪元', '尼尔：机械纪元'],
    engine: 'universal',
    modSubdir: 'data',
    nexusDomain: 'nierautomata',
  },
  {
    steamAppId: '1687950',
    name: 'Persona 5 Royal',
    aliases: ['persona 5', 'p5r', '女神异闻录5', '女神异闻录5皇家版'],
    engine: 'universal',
    modSubdir: 'Mods',
    nexusDomain: 'persona5royal',
  },
  {
    steamAppId: '1551360',
    name: 'Forza Horizon 5',
    aliases: ['forza horizon 5', '极限竞速地平线5', '地平线5'],
    engine: 'universal',
    modSubdir: 'Mods',
    nexusDomain: 'forzahorizon5',
  },
  {
    steamAppId: '227300',
    name: 'Euro Truck Simulator 2',
    aliases: ['euro truck simulator 2', 'ets2', '欧洲卡车模拟2', '欧卡2'],
    engine: 'universal',
    modSubdir: 'mod',
    nexusDomain: 'eurotrucksimulator2',
  },
  // Popular Non-Workshop Steam Games (Nexus Mods heavy)
  {
    steamAppId: '1903340',
    name: 'Clair Obscur: Expedition 33',
    aliases: ['clair obscur', 'expedition 33', '光与影', '33号远征队', '光与影：33号远征队'],
    engine: 'unreal',
    modSubdir: 'Sandfall/Content/Paks/~mods',
    nexusDomain: 'clairobscurexpedition33',
  },
  {
    steamAppId: '2623190',
    name: 'The Elder Scrolls IV: Oblivion Remastered',
    aliases: ['oblivion remastered', '上古卷轴4重制版', '老滚4重制版'],
    engine: 'unreal',
    modSubdir: 'OblivionRemastered/Content/Paks/~mods',
    nexusDomain: 'oblivionremastered',
  },
  {
    steamAppId: '1771300',
    name: 'Kingdom Come: Deliverance II',
    aliases: ['kingdom come deliverance 2', 'kcd2', '天国拯救2', '天国：拯救2'],
    engine: 'universal',
    modSubdir: 'Mods',
    nexusDomain: 'kingdomcomedeliverance2',
  },
  {
    steamAppId: '379430',
    name: 'Kingdom Come: Deliverance',
    aliases: ['kingdom come deliverance', 'kcd', '天国拯救', '天国：拯救'],
    engine: 'universal',
    modSubdir: 'Mods',
    nexusDomain: 'kingdomcomedeliverance',
  },
  {
    steamAppId: '1643320',
    name: 'S.T.A.L.K.E.R. 2: Heart of Chornobyl',
    aliases: ['stalker 2', '潜行者2', '潜行者 2'],
    engine: 'unreal',
    modSubdir: 'Stalker2/Content/Paks/~mods',
    nexusDomain: 'stalker2heartofchornobyl',
  },
  {
    steamAppId: '2054970',
    name: "Dragon's Dogma 2",
    aliases: ['dragons dogma 2', 'dd2', '龙之信条2', '龙之信条 2'],
    engine: 're-engine',
    modSubdir: 'natives',
    nexusDomain: 'dragonsdogma2',
  },
  {
    steamAppId: '601150',
    name: 'Devil May Cry 5',
    aliases: ['devil may cry 5', 'dmc5', '鬼泣5', '鬼泣 5'],
    engine: 're-engine',
    modSubdir: 'natives',
    nexusDomain: 'devilmaycry5',
  },
  {
    steamAppId: '1364780',
    name: 'Street Fighter 6',
    aliases: ['street fighter 6', 'sf6', '街头霸王6', '街霸6'],
    engine: 're-engine',
    modSubdir: 'natives',
    nexusDomain: 'streetfighter6',
  },
  {
    steamAppId: '952060',
    name: 'Resident Evil 3',
    aliases: ['resident evil 3', 're3', '生化危机3'],
    engine: 're-engine',
    modSubdir: 'natives',
    nexusDomain: 'residentevil32020',
  },
  {
    steamAppId: '1196590',
    name: 'Resident Evil Village',
    aliases: ['resident evil village', 're8', '生化危机8', '生化危机：村庄'],
    engine: 're-engine',
    modSubdir: 'natives',
    nexusDomain: 'residentevilvillage',
  },
  {
    steamAppId: '1627720',
    name: 'Lies of P',
    aliases: ['lies of p', '匹诺曹的谎言'],
    engine: 'unreal',
    modSubdir: 'LiesofP/Content/Paks/~mods',
    nexusDomain: 'liesofp',
  },
  {
    steamAppId: '2124490',
    name: 'SILENT HILL 2',
    aliases: ['silent hill 2', '寂静岭2', '寂静岭 2'],
    engine: 'unreal',
    modSubdir: 'SHProto/Content/Paks/~mods',
    nexusDomain: 'silenthill2',
  },
  {
    steamAppId: '1462040',
    name: 'FINAL FANTASY VII REMAKE INTERGRADE',
    aliases: ['final fantasy vii remake', 'ff7 remake', 'ff7r', '最终幻想7重制版'],
    engine: 'unreal',
    modSubdir: 'End/Content/Paks/~mods',
    nexusDomain: 'finalfantasy7remake',
  },
  {
    steamAppId: '2909400',
    name: 'FINAL FANTASY VII REBIRTH',
    aliases: ['final fantasy vii rebirth', 'ff7 rebirth', '最终幻想7重生'],
    engine: 'unreal',
    modSubdir: 'End/Content/Paks/~mods',
    nexusDomain: 'finalfantasy7rebirth',
  },
  {
    steamAppId: '2515020',
    name: 'FINAL FANTASY XVI',
    aliases: ['final fantasy xvi', 'ff16', '最终幻想16'],
    engine: 'universal',
    modSubdir: 'data',
    nexusDomain: 'finalfantasy16',
  },
  {
    steamAppId: '2161700',
    name: 'Persona 3 Reload',
    aliases: ['persona 3 reload', 'p3r', '女神异闻录3'],
    engine: 'unreal',
    modSubdir: 'P3R/Content/Paks/~mods',
    nexusDomain: 'persona3reload',
  },
  {
    steamAppId: '2679460',
    name: 'Metaphor: ReFantazio',
    aliases: ['metaphor refantazio', '暗喻幻想'],
    engine: 'universal',
    modSubdir: 'Mods',
    nexusDomain: 'metaphorrefantazio',
  },
  {
    steamAppId: '1778820',
    name: 'TEKKEN 8',
    aliases: ['tekken 8', '铁拳8', '铁拳 8'],
    engine: 'unreal',
    modSubdir: 'Polaris/Content/Paks/~mods',
    nexusDomain: 'tekken8',
  },
  {
    steamAppId: '2651280',
    name: "Marvel's Spider-Man 2",
    aliases: ['spider-man 2', '漫威蜘蛛侠2', '蜘蛛侠2'],
    engine: 'universal',
    modSubdir: 'Mods',
    nexusDomain: 'marvelsspiderman2',
  },
  {
    steamAppId: '2420110',
    name: 'Horizon Forbidden West Complete Edition',
    aliases: ['horizon forbidden west', '地平线西之绝境', '地平线：西之绝境'],
    engine: 'universal',
    modSubdir: 'Mods',
    nexusDomain: 'horizonforbiddenwest',
  },
  {
    steamAppId: '22380',
    name: 'Fallout: New Vegas',
    aliases: ['fallout new vegas', 'fnv', '辐射新维加斯', '辐射：新维加斯'],
    engine: 'bethesda',
    modSubdir: 'Data',
    nexusDomain: 'newvegas',
  },
  {
    steamAppId: '22370',
    name: 'Fallout 3',
    aliases: ['fallout 3', '辐射3'],
    engine: 'bethesda',
    modSubdir: 'Data',
    nexusDomain: 'fallout3',
  },
  {
    steamAppId: '2622380',
    name: 'ELDEN RING NIGHTREIGN',
    aliases: ['elden ring nightreign', 'nightreign', '艾尔登法环黑夜君临', '黑夜君临'],
    engine: 'universal',
    modSubdir: 'Game/mods',
    nexusDomain: 'eldenringnightreign',
  },
  {
    steamAppId: '2183900',
    name: 'Warhammer 40,000: Space Marine 2',
    aliases: ['space marine 2', '星际战士2', '战锤40k星际战士2'],
    engine: 'universal',
    modSubdir: 'client_pc/root/paks/client/default',
    nexusDomain: 'warhammer40000spacemarine2',
  },
  {
    steamAppId: '1845910',
    name: 'Dragon Age: The Veilguard',
    aliases: ['dragon age the veilguard', '龙腾世纪影障守护者'],
    engine: 'universal',
    modSubdir: 'Mods',
    nexusDomain: 'dragonagetheveilguard',
  },
  {
    steamAppId: '534380',
    name: 'Dying Light 2 Stay Human',
    aliases: ['dying light 2', '消逝的光芒2'],
    engine: 'universal',
    modSubdir: 'ph/source',
    nexusDomain: 'dyinglight2',
  },
  {
    steamAppId: '208650',
    name: 'Batman: Arkham Knight',
    aliases: ['batman arkham knight', '蝙蝠侠阿卡姆骑士'],
    engine: 'universal',
    modSubdir: 'DLC',
    nexusDomain: 'batmanarkhamknight',
  },
  {
    steamAppId: '848450',
    name: 'Subnautica: Below Zero',
    aliases: ['subnautica below zero', '深海迷航零度之下'],
    engine: 'bepinex',
    modSubdir: 'BepInEx/plugins',
    thunderstoreCommunity: 'subnautica-below-zero',
    nexusDomain: 'subnauticabelowzero',
  },
  {
    steamAppId: '2531310',
    name: 'The Last of Us Part II Remastered',
    aliases: ['the last of us part ii', 'the last of us part 2', '最后的生还者2', '美末2'],
    engine: 'universal',
    modSubdir: 'Mods',
    nexusDomain: 'thelastofuspart2',
  },
  {
    steamAppId: '1030300',
    name: 'Hollow Knight: Silksong',
    aliases: ['silksong', '空洞骑士丝之歌', '丝之歌'],
    engine: 'bepinex',
    modSubdir: 'BepInEx/plugins',
    nexusDomain: 'hollowknightsilksong',
  },
  {
    steamAppId: '870780',
    name: 'Control Ultimate Edition',
    aliases: ['control', '控制'],
    engine: 'universal',
    modSubdir: 'data_packfiles',
    nexusDomain: 'control',
  },
  {
    steamAppId: '356190',
    name: 'Middle-earth: Shadow of War',
    aliases: ['shadow of war', '中土世界战争之影'],
    engine: 'universal',
    modSubdir: 'Mods',
    nexusDomain: 'middleearthshadowofwar',
  },
  {
    steamAppId: '1328670',
    name: 'Mass Effect Legendary Edition',
    aliases: ['mass effect legendary edition', '质量效应传奇版'],
    engine: 'universal',
    modSubdir: 'Game',
    nexusDomain: 'masseffectlegendaryedition',
  },
  {
    steamAppId: '1971870',
    name: 'Mortal Kombat 1',
    aliases: ['mortal kombat 1', 'mk1', '真人快打1'],
    engine: 'unreal',
    modSubdir: 'MK12/Content/Paks/~mods',
    nexusDomain: 'mortalkombat1',
  },
  {
    steamAppId: '1774580',
    name: 'STAR WARS Jedi: Survivor',
    aliases: ['jedi survivor', '星球大战绝地幸存者'],
    engine: 'unreal',
    modSubdir: 'SwGame/Content/Paks/~mods',
    nexusDomain: 'starwarsjedisurvivor',
  },
  {
    steamAppId: '1501750',
    name: 'Lords of the Fallen',
    aliases: ['lords of the fallen', '堕落之主'],
    engine: 'unreal',
    modSubdir: 'LOTF2/Content/Paks/~mods',
    nexusDomain: 'lordsofthefallen2023',
  },
];

export function matchKnownGame(name: string, steamAppId?: string): KnownGameMeta | undefined {
  if (steamAppId) {
    const byId = KNOWN_GAMES_DB.find((g) => g.steamAppId === String(steamAppId));
    if (byId) return byId;
  }
  const norm = name.trim().toLowerCase();
  if (!norm) return undefined;
  return KNOWN_GAMES_DB.find(
    (g) =>
      g.name.toLowerCase() === norm ||
      g.aliases.some((a) => a === norm || norm.includes(a) || a.includes(norm))
  );
}

// ==================== Windows Registry Helper ====================

function readWindowsRegValue(keyPath: string, valueName: string): string | null {
  if (process.platform !== 'win32') return null;
  try {
    const out = execSync(`reg query "${keyPath}" /v "${valueName}"`, {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    });
    const lines = out.split(/\r?\n/);
    for (const line of lines) {
      const m = line.match(/REG_(?:SZ|EXPAND_SZ)\s+(.+)$/i);
      if (m && m[1]) return m[1].trim();
    }
  } catch {
    // key missing
  }
  return null;
}

// ==================== Directory Engine & EXE Auto-Detection ====================

function findUnrealPaksSubdir(gameDir: string): string | null {
  try {
    // Check direct Content/Paks
    if (fs.existsSync(path.join(gameDir, 'Content', 'Paks'))) {
      return 'Content/Paks/~mods';
    }
    // Check 1-level (Pal/Content/Paks, b1/Content/Paks, Sandfall/Content/Paks, End/Content/Paks, Stalker2/Content/Paks...)
    // and 2-level (Game/<Proj>/Content/Paks)
    for (const entry of fs.readdirSync(gameDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name.toLowerCase() === 'engine') continue;
      const lvl1 = path.join(gameDir, entry.name);
      if (fs.existsSync(path.join(lvl1, 'Content', 'Paks'))) {
        return `${entry.name}/Content/Paks/~mods`;
      }
      try {
        for (const sub of fs.readdirSync(lvl1, { withFileTypes: true })) {
          if (!sub.isDirectory() || sub.name.toLowerCase() === 'engine') continue;
          if (fs.existsSync(path.join(lvl1, sub.name, 'Content', 'Paks'))) {
            return `${entry.name}/${sub.name}/Content/Paks/~mods`;
          }
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function detectEngineFromDisk(
  gameDir: string,
  known?: KnownGameMeta
): { engine: EnginePreset; modSubdir: string } {
  if (known) {
    // Still verify exact Unreal subdir if present on disk
    if (known.engine === 'unreal' && fs.existsSync(gameDir)) {
      const realUnreal = findUnrealPaksSubdir(gameDir);
      if (realUnreal) return { engine: 'unreal', modSubdir: realUnreal };
    }
    return { engine: known.engine, modSubdir: known.modSubdir };
  }

  if (!gameDir || !fs.existsSync(gameDir)) {
    return { engine: 'universal', modSubdir: '' };
  }

  try {
    const topNames = new Set(fs.readdirSync(gameDir).map((n) => n.toLowerCase()));

    if (
      topNames.has('unityplayer.dll') ||
      topNames.has('bepinex') ||
      Array.from(topNames).some((n) => n.endsWith('_data'))
    ) {
      return { engine: 'bepinex', modSubdir: 'BepInEx/plugins' };
    }

    const unrealSub = findUnrealPaksSubdir(gameDir);
    if (unrealSub) {
      return { engine: 'unreal', modSubdir: unrealSub };
    }

    // Specific non-Workshop popular game layouts before generic Engine/ fallback
    if (fs.existsSync(path.join(gameDir, 'archive', 'pc', 'content'))) {
      return { engine: 'universal', modSubdir: 'archive/pc/mod' };
    }
    if (fs.existsSync(path.join(gameDir, 'GAMEDATA', 'PCBANKS'))) {
      return { engine: 'universal', modSubdir: 'GAMEDATA/PCBANKS/MODS' };
    }
    if (fs.existsSync(path.join(gameDir, 'Modules', 'Native'))) {
      return { engine: 'universal', modSubdir: 'Modules' };
    }
    if (fs.existsSync(path.join(gameDir, 'content', 'content0'))) {
      return { engine: 'universal', modSubdir: 'mods' };
    }
    if (fs.existsSync(path.join(gameDir, 'chunk', 'chunk0.bin'))) {
      return { engine: 'universal', modSubdir: 'nativePC' };
    }
    if (fs.existsSync(path.join(gameDir, 'Engine', 'Engine.pak'))) {
      // CryEngine (Kingdom Come: Deliverance 1/2)
      return { engine: 'universal', modSubdir: 'Mods' };
    }

    if (topNames.has('engine')) {
      return { engine: 'unreal', modSubdir: 'Content/Paks/~mods' };
    }

    if (
      topNames.has('re_chunk_000.pak') ||
      Array.from(topNames).some((n) => /^re_chunk_\d+\.pak$/i.test(n))
    ) {
      return { engine: 're-engine', modSubdir: 'natives' };
    }

    if (topNames.has('data')) {
      const dataDir = path.join(gameDir, 'Data');
      try {
        const dataFiles = fs.readdirSync(dataDir);
        if (dataFiles.some((f) => /\.(esm|ba2|bsa)$/i.test(f))) {
          return { engine: 'bethesda', modSubdir: 'Data' };
        }
      } catch {
        // ignore
      }
    }

    if (topNames.has('mods')) {
      return { engine: 'universal', modSubdir: 'Mods' };
    }
  } catch {
    // ignore
  }

  return { engine: 'universal', modSubdir: '' };
}

function detectMainExecutable(gameDir: string, gameName: string): string {
  if (!gameDir || !fs.existsSync(gameDir)) return '';
  const skipPattern =
    /(crash|unins|setup|redist|vc_redist|dxsetup|helper|updater|report|easyanticheat|battleye|launcher_installer)/i;

  const candidates: Array<{ rel: string; score: number }> = [];
  const nameTokens = gameName
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3);

  const scanLevel = (dir: string, depth: number) => {
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isFile() && entry.name.toLowerCase().endsWith('.exe')) {
          if (skipPattern.test(entry.name)) continue;
          const rel = path.relative(gameDir, full).replace(/\\/g, '/');
          const lower = entry.name.toLowerCase();
          let score = depth === 0 ? 50 : depth === 1 ? 30 : 15;
          if (nameTokens.some((tok) => lower.includes(tok))) score += 40;
          if (lower.includes('shipping')) score += 20;
          try {
            const sz = fs.statSync(full).size;
            score += Math.min(25, Math.floor(sz / (2 * 1024 * 1024)));
          } catch {
            // ignore
          }
          candidates.push({ rel, score });
        } else if (entry.isDirectory() && depth < 2) {
          if (!/^(engine|redist|_commonredist|directx|dotnet|bepinex|content|saved)$/i.test(entry.name)) {
            scanLevel(full, depth + 1);
          }
        }
      }
    } catch {
      // ignore
    }
  };

  scanLevel(gameDir, 0);
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.rel ?? '';
}

function readLocalSteamPosterDataUrl(steamRoot: string, appId: string): string | null {
  if (!steamRoot || !appId) return null;
  const cacheDir = path.join(steamRoot, 'appcache', 'librarycache');
  const paths = [
    path.join(cacheDir, `${appId}_library_hero.jpg`),
    path.join(cacheDir, appId, 'library_hero.jpg'),
    path.join(cacheDir, `${appId}_header.jpg`),
    path.join(cacheDir, appId, 'header.jpg'),
  ];
  for (const p of paths) {
    try {
      if (fs.existsSync(p)) {
        const stat = fs.statSync(p);
        if (stat.isFile() && stat.size > 1000 && stat.size < 2_500_000) {
          return `data:image/jpeg;base64,${fs.readFileSync(p).toString('base64')}`;
        }
      }
    } catch {
      // ignore
    }
  }
  return null;
}

// ==================== 1. Steam Library Auto-Scanner ====================

function getSteamRootPaths(): string[] {
  const roots = new Set<string>();
  const regCandidates = [
    readWindowsRegValue('HKCU\\Software\\Valve\\Steam', 'SteamPath'),
    readWindowsRegValue('HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath'),
    readWindowsRegValue('HKLM\\SOFTWARE\\Valve\\Steam', 'InstallPath'),
  ];
  for (const c of regCandidates) {
    if (c && fs.existsSync(c)) roots.add(path.resolve(c));
  }

  for (const drive of ['C', 'D', 'E', 'F', 'G']) {
    for (const sub of ['Program Files (x86)\\Steam', 'Program Files\\Steam', 'Steam']) {
      const full = `${drive}:\\${sub}`;
      if (fs.existsSync(path.join(full, 'steamapps'))) {
        roots.add(path.resolve(full));
      }
    }
  }
  return Array.from(roots);
}

function parseSteamLibraries(steamRoots: string[]): string[] {
  const libs = new Set<string>();
  for (const root of steamRoots) {
    if (fs.existsSync(path.join(root, 'steamapps'))) {
      libs.add(path.resolve(root));
    }
    const vdfPath = path.join(root, 'steamapps', 'libraryfolders.vdf');
    if (fs.existsSync(vdfPath)) {
      try {
        const raw = fs.readFileSync(vdfPath, 'utf-8');
        const re = /"path"\s+"([^"]+)"/gi;
        let m: RegExpExecArray | null;
        while ((m = re.exec(raw)) !== null) {
          const libPath = m[1].replace(/\\\\/g, '\\');
          if (fs.existsSync(path.join(libPath, 'steamapps'))) {
            libs.add(path.resolve(libPath));
          }
        }
      } catch {
        // ignore
      }
    }
  }

  // Also check top-level SteamLibrary folders on common fixed drives
  for (const drive of ['C', 'D', 'E', 'F', 'G']) {
    const candidate = `${drive}:\\SteamLibrary`;
    if (fs.existsSync(path.join(candidate, 'steamapps'))) {
      libs.add(path.resolve(candidate));
    }
  }
  return Array.from(libs);
}

const SKIP_STEAM_APPIDS = new Set([
  '228980', // Steamworks Common Redistributables
  '1070560', // Steam Linux Runtime
  '1391110', // Steam Linux Runtime - Soldier
  '1628350', // Steam Linux Runtime - Sniper
  '250820', // SteamVR
]);

function scanSteamGames(): DetectedGameItem[] {
  const steamRoots = getSteamRootPaths();
  const primarySteamRoot = steamRoots[0] || '';
  const libraries = parseSteamLibraries(steamRoots);
  const detected: DetectedGameItem[] = [];
  const seenAppIds = new Set<string>();

  for (const lib of libraries) {
    const steamappsDir = path.join(lib, 'steamapps');
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(steamappsDir);
    } catch {
      continue;
    }

    for (const file of entries) {
      if (!/^appmanifest_\d+\.acf$/i.test(file)) continue;
      try {
        const content = fs.readFileSync(path.join(steamappsDir, file), 'utf-8');
        const appId = content.match(/"appid"\s+"(\d+)"/i)?.[1];
        const name = content.match(/"name"\s+"([^"]+)"/i)?.[1];
        const installdir = content.match(/"installdir"\s+"([^"]+)"/i)?.[1];
        const sizeStr = content.match(/"SizeOnDisk"\s+"(\d+)"/i)?.[1];

        if (!appId || !name || !installdir) continue;
        if (SKIP_STEAM_APPIDS.has(appId) || seenAppIds.has(appId)) continue;
        if (/(proton|steamworks common|steam linux runtime|dedicated server|soundtrack|redistributables)/i.test(name)) {
          continue;
        }

        const installPath = path.join(steamappsDir, 'common', installdir);
        if (!fs.existsSync(installPath)) continue;

        seenAppIds.add(appId);
        const known = matchKnownGame(name, appId);
        const { engine, modSubdir } = detectEngineFromDisk(installPath, known);
        const executablePath = detectMainExecutable(installPath, name);

        // Prefer official Steam CDN library_hero.jpg (fast 250ms) and fallback to header.jpg or local librarycache
        const coverImage = getSteamHeroUrl(appId);
        const thumbImage =
          getSteamHeaderUrl(appId) || readLocalSteamPosterDataUrl(primarySteamRoot, appId) || coverImage;

        detected.push({
          id: `steam_${appId}`,
          name,
          storeSource: 'steam',
          steamAppId: appId,
          installPath,
          executablePath,
          engine,
          modSubdir,
          coverImage,
          thumbImage,
          thunderstoreCommunity: known?.thunderstoreCommunity,
          nexusDomain: known?.nexusDomain,
          sizeBytes: sizeStr ? Number(sizeStr) : undefined,
        });
      } catch {
        // skip unreadable manifest
      }
    }
  }

  return detected;
}

// ==================== 2. Epic Games Store Auto-Scanner ====================

function scanEpicGames(): DetectedGameItem[] {
  const manifestsDir = 'C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests';
  if (!fs.existsSync(manifestsDir)) return [];

  const detected: DetectedGameItem[] = [];
  try {
    for (const file of fs.readdirSync(manifestsDir)) {
      if (!file.toLowerCase().endsWith('.item')) continue;
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(manifestsDir, file), 'utf-8')) as {
          DisplayName?: string;
          InstallLocation?: string;
          LaunchExecutable?: string;
          InstallSize?: number;
          bIsIncompleteInstall?: boolean;
        };
        if (!raw.DisplayName || !raw.InstallLocation || raw.bIsIncompleteInstall) continue;
        if (!fs.existsSync(raw.InstallLocation)) continue;

        const known = matchKnownGame(raw.DisplayName);
        const { engine, modSubdir } = detectEngineFromDisk(raw.InstallLocation, known);
        const appId = known?.steamAppId;

        detected.push({
          id: `epic_${raw.DisplayName.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase()}`,
          name: raw.DisplayName,
          storeSource: 'epic',
          steamAppId: appId,
          installPath: path.resolve(raw.InstallLocation),
          executablePath:
            raw.LaunchExecutable || detectMainExecutable(raw.InstallLocation, raw.DisplayName),
          engine,
          modSubdir,
          coverImage: appId ? getSteamHeroUrl(appId) : './covers/star-voyager.jpg',
          thumbImage: appId ? getSteamHeaderUrl(appId) : './covers/star-voyager.jpg',
          thunderstoreCommunity: known?.thunderstoreCommunity,
          nexusDomain: known?.nexusDomain,
          sizeBytes: raw.InstallSize,
        });
      } catch {
        // ignore bad item
      }
    }
  } catch {
    // ignore
  }
  return detected;
}

// ==================== 3. Xbox Game Pass Auto-Scanner ====================

function scanXboxGames(): DetectedGameItem[] {
  const detected: DetectedGameItem[] = [];
  for (const drive of ['C', 'D', 'E', 'F', 'G']) {
    const xboxRoot = `${drive}:\\XboxGames`;
    if (!fs.existsSync(xboxRoot)) continue;
    try {
      for (const entry of fs.readdirSync(xboxRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const gameRoot = path.join(xboxRoot, entry.name);
        const contentDir = path.join(gameRoot, 'Content');
        const installPath = fs.existsSync(contentDir) ? contentDir : gameRoot;
        const exe = detectMainExecutable(installPath, entry.name);
        if (!exe) continue;

        const known = matchKnownGame(entry.name);
        const { engine, modSubdir } = detectEngineFromDisk(installPath, known);
        const appId = known?.steamAppId;

        detected.push({
          id: `xbox_${entry.name.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase()}`,
          name: entry.name,
          storeSource: 'xbox',
          steamAppId: appId,
          installPath,
          executablePath: exe,
          engine,
          modSubdir,
          coverImage: appId ? getSteamHeroUrl(appId) : './covers/star-voyager.jpg',
          thumbImage: appId ? getSteamHeaderUrl(appId) : './covers/star-voyager.jpg',
          thunderstoreCommunity: known?.thunderstoreCommunity,
          nexusDomain: known?.nexusDomain,
        });
      }
    } catch {
      // ignore
    }
  }
  return detected;
}

// ==================== 4. GOG Galaxy Auto-Scanner ====================

function scanGogGames(): DetectedGameItem[] {
  if (process.platform !== 'win32') return [];
  const detected: DetectedGameItem[] = [];
  try {
    const out = execSync('reg query "HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games"', {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    });
    const subkeys = out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith('HKEY_'));

    for (const key of subkeys.slice(0, 40)) {
      const name = readWindowsRegValue(key, 'gameName');
      const installPath = readWindowsRegValue(key, 'path');
      const exe = readWindowsRegValue(key, 'exe');
      if (!name || !installPath || !fs.existsSync(installPath)) continue;

      const known = matchKnownGame(name);
      const { engine, modSubdir } = detectEngineFromDisk(installPath, known);
      const appId = known?.steamAppId;

      detected.push({
        id: `gog_${path.basename(key)}`,
        name,
        storeSource: 'gog',
        steamAppId: appId,
        installPath: path.resolve(installPath),
        executablePath: exe || detectMainExecutable(installPath, name),
        engine,
        modSubdir,
        coverImage: appId ? getSteamHeroUrl(appId) : './covers/star-voyager.jpg',
        thumbImage: appId ? getSteamHeaderUrl(appId) : './covers/star-voyager.jpg',
        thunderstoreCommunity: known?.thunderstoreCommunity,
        nexusDomain: known?.nexusDomain,
      });
    }
  } catch {
    // no GOG installed
  }
  return detected;
}

// ==================== Combined Scan + Poster Resolver ====================

export async function scanInstalledPCGames(existingGames: GameConfig[]): Promise<DetectedGameItem[]> {
  const all = [
    ...scanSteamGames(),
    ...scanEpicGames(),
    ...scanXboxGames(),
    ...scanGogGames(),
  ];

  // Deduplicate by normalized installPath
  const seenPaths = new Set<string>();
  const unique: DetectedGameItem[] = [];

  const existingPaths = new Set(
    existingGames.map((g) => g.installPath?.trim().toLowerCase()).filter(Boolean)
  );
  const existingAppIds = new Set(existingGames.map((g) => g.steamAppId).filter(Boolean));
  const existingNames = new Set(existingGames.map((g) => g.name.trim().toLowerCase()));

  for (const item of all) {
    const normPath = path.resolve(item.installPath).toLowerCase();
    if (seenPaths.has(normPath)) continue;
    seenPaths.add(normPath);

    // For non-Steam games without a known AppID, try CheapShark quickly (non-blocking) to grab real poster
    if (!item.steamAppId) {
      try {
        const posters = await searchOfficialGamePosters(item.name);
        if (posters[0]) {
          item.steamAppId = posters[0].steamAppId;
          item.coverImage = posters[0].coverImage;
          item.thumbImage = posters[0].thumbImage;
        }
      } catch {
        // keep fallback
      }
    }

    item.alreadyAdded =
      existingPaths.has(normPath) ||
      Boolean(item.steamAppId && existingAppIds.has(item.steamAppId)) ||
      existingNames.has(item.name.trim().toLowerCase());

    unique.push(item);
  }

  // Sort: known moddable games first, then alphabetically
  unique.sort((a, b) => {
    const aKnown = a.thunderstoreCommunity || a.nexusDomain ? 1 : 0;
    const bKnown = b.thunderstoreCommunity || b.nexusDomain ? 1 : 0;
    if (aKnown !== bKnown) return bKnown - aKnown;
    return a.name.localeCompare(b.name);
  });

  return unique;
}

/**
 * Searches for official Steam hero banners (`library_hero.jpg`) and header posters (`header.jpg`)
 * by game title (Chinese or English) or Steam AppID!
 */
export function findSteamExecutable(): string | null {
  for (const root of getSteamRootPaths()) {
    const exe = path.join(root, 'steam.exe');
    if (fs.existsSync(exe)) return exe;
  }
  return null;
}

const BAIKE_IGNORED_EN = new Set([
  'pc',
  'ps4',
  'ps5',
  'ios',
  'android',
  'rpg',
  'arpg',
  'mmorpg',
  'fps',
  'tps',
  'slg',
  'act',
  'avg',
  'moba',
  'steam',
  'epic',
  'wegame',
  'switch',
  'xbox',
  'windows',
  'playstation',
  'project',
]);

function stripHtml(raw: string): string {
  return raw
    .replace(/<sup[^>]*>[\s\S]*?<\/sup>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractEnglishCandidatesFromText(raw: string): string[] {
  const cleaned = stripHtml(raw);
  const found: string[] = [];
  const matches = cleaned.match(/[A-Za-z][A-Za-z0-9:'’&\-!., ]{2,55}/g) ?? [];
  for (const m of matches) {
    const candidate = m
      .replace(/\(英文\)|\(英\)|\(外文\)/gi, '')
      .replace(/^[\s:：\-.,]+|[\s:：\-.,]+$/g, '')
      .trim();
    if (candidate.length < 3) continue;
    if (BAIKE_IGNORED_EN.has(candidate.toLowerCase())) continue;
    if (/^(http|www\.)/i.test(candidate)) continue;
    if (!found.some((x) => x.toLowerCase() === candidate.toLowerCase())) {
      found.push(candidate);
    }
  }
  return found;
}

export async function lookupChineseGameViaBaike(
  query: string
): Promise<{ englishNames: string[]; fallbackImage?: string }> {
  const englishNames: string[] = [];
  let fallbackImage: string | undefined;

  try {
    const res = await smartFetch(
      `https://baike.baidu.com/api/openapi/BaikeLemmaCardApi?scope=103&format=json&appid=379020&bk_key=${encodeURIComponent(query)}`,
      {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
        timeoutMs: 3800,
      }
    );
    if (!res.ok) return { englishNames };
    const data = (await res.json()) as {
      card?: Array<{ name?: string; value?: string | string[] }>;
      abstract?: string;
      image?: string;
    };

    for (const item of data.card ?? []) {
      const keyName = item.name || '';
      if (!/原版名称|外文名|英文名|别名|其他名称/i.test(keyName)) continue;
      const values = Array.isArray(item.value) ? item.value : item.value ? [item.value] : [];
      for (const v of values) {
        for (const en of extractEnglishCandidatesFromText(v)) {
          if (!englishNames.some((x) => x.toLowerCase() === en.toLowerCase())) {
            englishNames.push(en);
          }
        }
      }
    }

    if (data.abstract) {
      const parenMatch = data.abstract.match(/[（(]([^）)]{3,80})[）)]/);
      if (parenMatch && parenMatch[1]) {
        for (const en of extractEnglishCandidatesFromText(parenMatch[1])) {
          if (!englishNames.some((x) => x.toLowerCase() === en.toLowerCase())) {
            englishNames.push(en);
          }
        }
      }
    }

    if (data.image && /^https?:\/\//i.test(data.image)) {
      fallbackImage = data.image;
    }
  } catch {
    // non-fatal
  }

  return { englishNames: englishNames.slice(0, 3), fallbackImage };
}

interface SgdbGameSearchItem {
  game?: {
    id?: number;
    name?: string;
    external_platform_data?: {
      steam?: Array<{ id?: string | number }>;
    };
  };
  assets?: Array<{
    url?: string;
    thumb?: string;
    width?: number;
    height?: number;
  }>;
}

function isStaticImageUrl(url?: string): url is string {
  return Boolean(url && /^https?:\/\//i.test(url) && /\.(jpg|jpeg|png|webp)(\?|$)/i.test(url));
}

async function searchSteamGridDbHeroes(term: string): Promise<PosterSearchResult[]> {
  const out: PosterSearchResult[] = [];
  try {
    const res = await smartFetch('https://www.steamgriddb.com/api/public/search/main/games', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
      body: JSON.stringify({
        asset_type: 'hero',
        term,
        offset: 0,
        limit: 6,
        filters: { type: ['static'] },
      }),
      timeoutMs: 5500,
    });
    if (!res.ok) return out;
    const json = (await res.json()) as {
      success?: boolean;
      data?: { games?: SgdbGameSearchItem[] };
    };
    const games = (json.data?.games ?? []).filter((g) => g.game?.name && (g.assets?.length ?? 0) > 0);
    const maxAssetsPerGame = games.length === 1 ? 4 : 1;

    for (const item of games) {
      const gameName = item.game?.name || term;
      const steamIdRaw = item.game?.external_platform_data?.steam?.[0]?.id;
      const steamId = steamIdRaw ? String(steamIdRaw) : '';
      const staticAssets = (item.assets ?? [])
        .filter((a) => isStaticImageUrl(a.url) && !/\.webm(\?|$)/i.test(a.thumb || ''))
        .sort((a, b) => {
          const rank = (u?: string) => (/\.jpe?g(\?|$)/i.test(u || '') ? 0 : /\.png(\?|$)/i.test(u || '') ? 1 : 2);
          return rank(a.url) - rank(b.url);
        });
      let added = 0;

      for (const asset of staticAssets) {
        if (added >= maxAssetsPerGame) break;
        const heroUrl = asset.url!;
        const thumbUrl = isStaticImageUrl(asset.thumb) ? asset.thumb : heroUrl;
        out.push({
          title: added === 0 ? gameName : `${gameName} #${added + 1}`,
          steamAppId: added === 0 ? steamId : '',
          coverImage: heroUrl,
          thumbImage: thumbUrl,
        });
        added++;
      }
    }
  } catch {
    // non-fatal
  }
  return out;
}

async function searchCheapSharkSteamApps(term: string): Promise<PosterSearchResult[]> {
  const out: PosterSearchResult[] = [];
  try {
    const res = await smartFetch(
      `https://www.cheapshark.com/api/1.0/games?title=${encodeURIComponent(term)}&limit=6`,
      {
        headers: { 'User-Agent': 'Star_Modmanager/1.0.0 (desktop-mod-manager)' },
        timeoutMs: 5500,
      }
    );
    if (!res.ok) return out;
    const list = (await res.json()) as Array<{
      external?: string;
      steamAppID?: string | null;
    }>;
    for (const item of list) {
      if (item.steamAppID && item.external) {
        out.push({
          title: item.external,
          steamAppId: item.steamAppID,
          coverImage: getSteamHeroUrl(item.steamAppID),
          thumbImage: getSteamHeaderUrl(item.steamAppID),
        });
      }
    }
  } catch {
    // non-fatal
  }
  return out;
}

export async function searchOfficialGamePosters(query: string): Promise<PosterSearchResult[]> {
  const q = query.trim();
  if (!q) return [];

  const results: PosterSearchResult[] = [];
  const seenKeys = new Set<string>();

  const pushResult = (item: PosterSearchResult) => {
    const key = item.steamAppId ? `steam:${item.steamAppId}` : `url:${item.coverImage}`;
    if (!item.coverImage || seenKeys.has(key)) return;
    seenKeys.add(key);
    results.push(item);
  };

  // 0. Direct numeric Steam AppID
  if (/^\d{3,8}$/.test(q)) {
    const known = KNOWN_GAMES_DB.find((g) => g.steamAppId === q);
    pushResult({
      title: known?.name ?? `Steam App #${q}`,
      steamAppId: q,
      coverImage: getSteamHeroUrl(q),
      thumbImage: getSteamHeaderUrl(q),
    });
    return results;
  }

  // 1. Instant local dictionary match (Chinese & English games)
  const qLower = q.toLowerCase();
  for (const g of KNOWN_GAMES_DB) {
    if (
      g.name.toLowerCase().includes(qLower) ||
      g.aliases.some((a) => a.includes(qLower) || qLower.includes(a))
    ) {
      pushResult({
        title: g.name,
        steamAppId: g.steamAppId,
        coverImage: getSteamHeroUrl(g.steamAppId),
        thumbImage: getSteamHeaderUrl(g.steamAppId),
      });
    }
  }

  // 2. For Chinese queries, translate/resolve official English game titles via Baidu Baike
  const hasCjk = /[\u4e00-\u9fff]/.test(q);
  const searchTerms: string[] = [];
  let baikeFallbackImage: string | undefined;

  if (hasCjk) {
    const baike = await lookupChineseGameViaBaike(q);
    baikeFallbackImage = baike.fallbackImage;
    for (const en of baike.englishNames) {
      if (!searchTerms.some((t) => t.toLowerCase() === en.toLowerCase())) {
        searchTerms.push(en);
      }
    }
  }
  if (!searchTerms.some((t) => t.toLowerCase() === qLower)) {
    searchTerms.push(q);
  }

  // 3. Parallel SteamGridDB (Steam + Non-Steam HD Heroes!) + CheapShark (Steam AppIDs)
  const effectiveTerms = searchTerms.slice(0, 2);
  const settled = await Promise.all(
    effectiveTerms.flatMap((term) => [
      searchSteamGridDbHeroes(term),
      /[\u4e00-\u9fff]/.test(term) ? Promise.resolve([]) : searchCheapSharkSteamApps(term),
    ])
  );

  for (const batch of settled) {
    for (const item of batch) {
      pushResult(item);
    }
  }

  // 4. Fallback to Baike official cover if nothing else matched
  if (results.length === 0 && baikeFallbackImage) {
    pushResult({
      title: q,
      steamAppId: '',
      coverImage: baikeFallbackImage,
      thumbImage: baikeFallbackImage,
    });
  }

  return results.slice(0, 8);
}

function findSteamLocalCachedPoster(appCacheDir: string, kind: 'hero' | 'header'): string | null {
  if (!fs.existsSync(appCacheDir)) return null;
  const candidates: Array<{ filePath: string; score: number }> = [];

  const scan = (dir: string, depth: number) => {
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory() && depth < 2) {
          scan(full, depth + 1);
        } else if (entry.isFile() && /\.(jpg|jpeg|png|webp)$/i.test(entry.name)) {
          const lower = entry.name.toLowerCase();
          if (lower.includes('_blur') || lower.startsWith('logo')) continue;
          let score = 0;
          if (kind === 'hero') {
            if (lower.startsWith('library_hero')) score = 100;
            else if (lower.startsWith('library_header') || lower.startsWith('header')) score = 60;
            else if (lower.startsWith('library_capsule')) score = 30;
          } else {
            if (lower.startsWith('library_header') || lower.startsWith('header')) score = 100;
            else if (lower.startsWith('library_hero')) score = 70;
            else if (lower.startsWith('library_capsule')) score = 40;
          }
          if (score > 0) {
            if (lower.includes('schinese')) score += 10;
            try {
              if (fs.statSync(full).size > 1000) {
                candidates.push({ filePath: full, score });
              }
            } catch {
              // ignore
            }
          }
        }
      }
    } catch {
      // ignore
    }
  };

  scan(appCacheDir, 0);
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.filePath ?? null;
}

/**
 * Resolves official game poster bytes for a Steam AppID (`hero` = library_hero.jpg, `header` = header.jpg):
 * 1. Local Steam `appcache/librarycache` on SSD (supports both flat legacy files and 2025+ `<appid>/<hash>/` subfolders, 0ms offline!)
 * 2. App local disk poster cache (`<cacheDir>/<appId>_<kind>.jpg`)
 * 3. Steam official Fastly CDN (`shared.fastly.steamstatic.com`) with automatic fallback hero -> header
 */
export async function resolveOfficialPosterBytes(
  appId: string,
  kind: 'hero' | 'header',
  cacheDir: string
): Promise<{ data: Buffer; contentType: string } | null> {
  if (!/^\d+$/.test(appId)) return null;
  fs.mkdirSync(cacheDir, { recursive: true });

  const fileNames =
    kind === 'hero' ? ['library_hero.jpg', 'header.jpg'] : ['header.jpg', 'library_hero.jpg'];

  // 1. Check local Steam librarycache folders across all detected Steam roots (0ms!)
  const steamRoots = getSteamRootPaths();
  for (const root of steamRoots) {
    const libCache = path.join(root, 'appcache', 'librarycache');
    // Modern Steam layout: <appId>/... (including <appId>/<sha1-hash>/library_hero.jpg & schinese variants!)
    const nestedHit = findSteamLocalCachedPoster(path.join(libCache, appId), kind);
    if (nestedHit) {
      try {
        return { data: fs.readFileSync(nestedHit), contentType: 'image/jpeg' };
      } catch {
        // ignore
      }
    }
    // Legacy flat layout: <appId>_library_hero.jpg
    for (const fname of fileNames) {
      const legacyPath = path.join(libCache, `${appId}_${fname}`);
      try {
        if (fs.existsSync(legacyPath) && fs.statSync(legacyPath).size > 1000) {
          return { data: fs.readFileSync(legacyPath), contentType: 'image/jpeg' };
        }
      } catch {
        // ignore
      }
    }
  }

  // 2. Check our own disk cache
  const diskCachePath = path.join(cacheDir, `${appId}_${kind}.jpg`);
  try {
    if (fs.existsSync(diskCachePath) && fs.statSync(diskCachePath).size > 1000) {
      return { data: fs.readFileSync(diskCachePath), contentType: 'image/jpeg' };
    }
  } catch {
    // ignore
  }

  // 3. Fetch from official Steam Fastly CDN (auto fallback library_hero.jpg -> header.jpg)
  for (const fname of fileNames) {
    const url = `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/${fname}`;
    try {
      const res = await smartFetch(url, {
        headers: { 'User-Agent': 'Star_Modmanager/1.0.0' },
        timeoutMs: 8000,
      });
      if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > 1000) {
          try {
            fs.writeFileSync(diskCachePath, buf);
          } catch {
            // non-fatal
          }
          return { data: buf, contentType: res.headers.get('content-type') || 'image/jpeg' };
        }
      }
    } catch {
      // try next fallback
    }
  }

  return null;
}

/**
 * Inspects a user-picked local game directory to auto-fill game name, exe, engine, modSubdir, and official poster!
 */
export async function inspectCustomGameFolder(folderPath: string): Promise<{
  name: string;
  installPath: string;
  executablePath: string;
  engine: EnginePreset;
  modSubdir: string;
  steamAppId?: string;
  coverImage?: string;
  thumbImage?: string;
  thunderstoreCommunity?: string;
  nexusDomain?: string;
}> {
  const abs = path.resolve(folderPath);
  const folderName = path.basename(abs);
  const known = matchKnownGame(folderName);
  const { engine, modSubdir } = detectEngineFromDisk(abs, known);
  const executablePath = detectMainExecutable(abs, known?.name || folderName);

  let steamAppId = known?.steamAppId;
  let coverImage = steamAppId ? getSteamHeroUrl(steamAppId) : undefined;
  let thumbImage = steamAppId ? getSteamHeaderUrl(steamAppId) : undefined;

  if (!steamAppId) {
    try {
      const posters = await searchOfficialGamePosters(folderName);
      if (posters[0]) {
        steamAppId = posters[0].steamAppId;
        coverImage = posters[0].coverImage;
        thumbImage = posters[0].thumbImage;
      }
    } catch {
      // non-fatal
    }
  }

  return {
    name: known?.name || folderName,
    installPath: abs,
    executablePath,
    engine,
    modSubdir,
    steamAppId,
    coverImage,
    thumbImage,
    thunderstoreCommunity: known?.thunderstoreCommunity,
    nexusDomain: known?.nexusDomain,
  };
}

/**
 * Reads a user-picked local image file and converts it to a data URI for custom posters.
 */
export function readLocalImageAsDataUrl(filePath: string): string {
  if (!fs.existsSync(filePath)) {
    throw new Error(`找不到图片文件：${filePath}`);
  }
  const stat = fs.statSync(filePath);
  if (stat.size > 10 * 1024 * 1024) {
    throw new Error('自定义封面图片不能超过 10 MB');
  }
  const ext = path.extname(filePath).toLowerCase();
  const mime =
    ext === '.png'
      ? 'image/png'
      : ext === '.webp'
        ? 'image/webp'
        : ext === '.gif'
          ? 'image/gif'
          : 'image/jpeg';
  const buf = fs.readFileSync(filePath);
  return `data:${mime};base64,${buf.toString('base64')}`;
}
