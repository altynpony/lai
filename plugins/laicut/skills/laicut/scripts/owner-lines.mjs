// The line the owner gets when a Laicut analysis starts: what went there, that
// the original stays, the minutes, how to stop. And its past form, for after
// the upload. Finished sentences in eight languages; English for any other.
//
// The program does not know which language the owner speaks: Claude says it
// with `--speak` at the start.

const NAMES = {
  en: ['en', 'eng', 'english'],
  ru: ['ru', 'rus', 'russian', 'русский', 'по-русски'],
  be: ['be', 'bel', 'by', 'belarusian', 'belarussian', 'беларуская', 'па-беларуску', 'белорусский'],
  uk: ['uk', 'ukr', 'ua', 'ukrainian', 'українська', 'украинский'],
  pl: ['pl', 'pol', 'polish', 'polski'],
  de: ['de', 'deu', 'ger', 'german', 'deutsch'],
  fr: ['fr', 'fra', 'fre', 'french', 'français', 'francais'],
  es: ['es', 'spa', 'spanish', 'español', 'espanol', 'castellano'],
};

/** The language of the line for what Claude passed with --speak: one of the eight codes, or null when there is no finished sentence for it. */
export function speakCode(value) {
  if (typeof value !== 'string') return null;
  const asked = value.trim().toLowerCase();
  const short = asked.split(/[-_]/)[0];
  for (const [code, names] of Object.entries(NAMES)) if (names.includes(asked) || names.includes(short)) return code;
  return null;
}
export const SPEAK_CODES = Object.keys(NAMES);

// Hours, minutes and seconds, as short as on a clock.
const UNITS = {
  en: ['h', 'min', 's', 'no time'], ru: ['ч', 'мин', 'с', '0 мин'], be: ['гадз', 'хв', 'с', '0 хв'], uk: ['год', 'хв', 'с', '0 хв'],
  pl: ['godz.', 'min', 's', '0 min'], de: ['Std.', 'Min.', 'Sek.', '0 Min.'], fr: ['h', 'min', 's', '0 min'], es: ['h', 'min', 's', '0 min'],
};
export function clockIn(code, seconds) {
  const [h, min, s, none] = UNITS[code] ?? UNITS.en;
  if (!(seconds > 0)) return none;
  if (seconds < 90) return Math.round(seconds) + ' ' + s;
  const minutes = Math.round(seconds / 60), hours = Math.floor(minutes / 60);
  return hours ? hours + ' ' + h + ' ' + (minutes % 60) + ' ' + min : minutes + ' ' + min;
}

// After a number, Russian, Belarusian and Ukrainian take the singular for 1, 21, 31 ... (but not 11).
const likeOne = count => count % 10 === 1 && count % 100 !== 11;

// Each language: f = { sound: only sound went, count: recordings, used, had: clock texts or '', sent: the upload is over }.
const LINES = {
  en(f) {
    const what = (f.sound ? 'the sound' : 'the sound and a small copy of the picture') + ' of ' + (f.count === 1 ? 'the recording' : 'the ' + f.count + ' recordings');
    const stays = (f.count === 1 ? 'the original stays' : 'the originals stay') + ' on this computer. ';
    const had = f.had ? ' (you had ' + f.had + ')' : '';
    if (f.sent) return 'I have sent ' + what + ' to Laicut to be analyzed; ' + stays + (f.used ? 'It took ' + f.used + ' of your plan' + had + '.' : 'It was analyzed before, so it took nothing from your plan.');
    return 'I have started with Laicut: ' + what + ' go' + (f.sound ? 'es' : '') + ' there to be analyzed; ' + stays +
      (f.used ? 'It takes ' + f.used + ' of your plan' + had + '.' : 'It was analyzed before, so it takes nothing from your plan.') +
      ' To stop it, tell me now: the time is taken only when the upload has finished.';
  },
  ru(f) {
    const of = f.count === 1 ? 'записи' : f.count + ' ' + (likeOne(f.count) ? 'записи' : 'записей');
    const stays = (f.count === 1 ? 'оригинал остаётся' : 'оригиналы остаются') + ' на этом компьютере. ';
    const had = f.had ? ' (было ' + f.had + ')' : '';
    const before = f.count === 1 ? 'Эта запись уже была проанализирована' : 'Эти записи уже были проанализированы';
    if (f.sent) return 'В Laicut на анализ ' + (f.sound ? 'отправлен звук ' : 'отправлены звук и уменьшенная копия изображения ') + of + '; ' + stays +
      (f.used ? 'С вашего тарифа списано ' + f.used + had + '.' : before + ', поэтому время с тарифа не списано.');
    return 'Анализ в Laicut запущен: туда ' + (f.sound ? 'уходит звук ' : 'уходят звук и уменьшенная копия изображения ') + of + '; ' + stays +
      (f.used ? 'С вашего тарифа будет списано ' + f.used + had + '.' : before + ', поэтому время с тарифа не списывается.') +
      ' Чтобы остановить, скажите сейчас: время списывается, только когда загрузка закончится.';
  },
  be(f) {
    const of = f.count === 1 ? 'запісу' : f.count + ' ' + (likeOne(f.count) ? 'запісу' : 'запісаў');
    const stays = (f.count === 1 ? 'арыгінал застаецца' : 'арыгіналы застаюцца') + ' на гэтым камп\u2019ютары. ';
    const had = f.had ? ' (было ' + f.had + ')' : '';
    const before = f.count === 1 ? 'Гэты запіс ужо быў прааналізаваны' : 'Гэтыя запісы ўжо былі прааналізаваныя';
    if (f.sent) return 'У Laicut на аналіз ' + (f.sound ? 'адпраўлены гук ' : 'адпраўлены гук і зменшаная копія выявы ') + of + '; ' + stays +
      (f.used ? 'З вашага тарыфу спісана ' + f.used + had + '.' : before + ', таму час з тарыфу не спісаны.');
    return 'Аналіз у Laicut запушчаны: туды ' + (f.sound ? 'ідзе гук ' : 'ідуць гук і зменшаная копія выявы ') + of + '; ' + stays +
      (f.used ? 'З вашага тарыфу будзе спісана ' + f.used + had + '.' : before + ', таму час з тарыфу не спісваецца.') +
      ' Каб спыніць, скажыце цяпер: час спісваецца, толькі калі загрузка скончыцца.';
  },
  uk(f) {
    const of = f.count === 1 ? 'запису' : f.count + ' ' + (likeOne(f.count) ? 'запису' : 'записів');
    const stays = (f.count === 1 ? 'оригінал залишається' : 'оригінали залишаються') + ' на цьому комп\u2019ютері. ';
    const had = f.had ? ' (було ' + f.had + ')' : '';
    const before = f.count === 1 ? 'Цей запис уже було проаналізовано' : 'Ці записи вже було проаналізовано';
    if (f.sent) return 'До Laicut на аналіз надіслано ' + (f.sound ? 'звук ' : 'звук і зменшену копію зображення ') + of + '; ' + stays +
      (f.used ? 'З вашого тарифу списано ' + f.used + had + '.' : before + ', тому час із тарифу не списано.');
    return 'Аналіз у Laicut запущено: туди ' + (f.sound ? 'надходить звук ' : 'надходять звук і зменшена копія зображення ') + of + '; ' + stays +
      (f.used ? 'З вашого тарифу буде списано ' + f.used + had + '.' : before + ', тому час із тарифу не списується.') +
      ' Щоб зупинити, скажіть зараз: час списується, лише коли завантаження завершиться.';
  },
  pl(f) {
    const of = f.count === 1 ? 'nagrania' : f.count + ' nagrań';
    const stays = (f.count === 1 ? 'oryginał zostaje' : 'oryginały zostają') + ' na tym komputerze. ';
    const had = f.had ? ' (było ' + f.had + ')' : '';
    const before = f.count === 1 ? 'To nagranie było już analizowane' : 'Te nagrania były już analizowane';
    if (f.sent) return 'Do Laicut wysłano do analizy ' + (f.sound ? 'dźwięk ' : 'dźwięk i pomniejszoną kopię obrazu ') + of + '; ' + stays +
      (f.used ? 'Z Twojego planu pobrano ' + f.used + had + '.' : before + ', więc nic nie ubyło z Twojego planu.');
    return 'Analiza w Laicut została uruchomiona: ' + (f.sound ? 'trafia tam dźwięk ' : 'trafiają tam dźwięk i pomniejszona kopia obrazu ') + of + '; ' + stays +
      (f.used ? 'Z Twojego planu zostanie pobrane ' + f.used + had + '.' : before + ', więc nic nie ubywa z Twojego planu.') +
      ' Aby to zatrzymać, powiedz teraz: czas jest pobierany dopiero po zakończeniu przesyłania.';
  },
  de(f) {
    const of = f.count === 1 ? 'der Aufnahme' : 'der ' + f.count + ' Aufnahmen';
    const stays = (f.count === 1 ? 'das Original bleibt' : 'die Originale bleiben') + ' auf diesem Computer. ';
    const had = f.had ? ' (vorher: ' + f.had + ')' : '';
    const before = f.count === 1 ? 'Die Aufnahme wurde schon einmal analysiert' : 'Die Aufnahmen wurden schon einmal analysiert';
    if (f.sent) return 'An Laicut zur Analyse gesendet: ' + (f.sound ? 'der Ton ' : 'der Ton und eine verkleinerte Kopie des Bildes ') + of + '; ' + stays +
      (f.used ? 'Verbraucht wurden ' + f.used + ' aus Ihrem Tarif' + had + '.' : before + ', deshalb wurde keine Zeit abgezogen.');
    return 'Die Analyse bei Laicut ist gestartet: Dorthin ' + (f.sound ? 'geht der Ton ' : 'gehen der Ton und eine verkleinerte Kopie des Bildes ') + of + '; ' + stays +
      (f.used ? 'Das verbraucht ' + f.used + ' aus Ihrem Tarif' + had + '.' : before + ', deshalb wird keine Zeit abgezogen.') +
      ' Zum Stoppen sagen Sie es jetzt: Die Zeit wird erst abgezogen, wenn das Hochladen beendet ist.';
  },
  fr(f) {
    const of = f.count === 1 ? 'de l\u2019enregistrement' : 'des ' + f.count + ' enregistrements';
    const stays = (f.count === 1 ? 'l\u2019original reste' : 'les originaux restent') + ' sur cet ordinateur. ';
    const had = f.had ? ' (vous aviez ' + f.had + ')' : '';
    const before = f.count === 1 ? 'Cet enregistrement a déjà été analysé' : 'Ces enregistrements ont déjà été analysés';
    if (f.sent) return 'Envoyé à Laicut pour analyse : ' + (f.sound ? 'le son ' : 'le son et une petite copie de l\u2019image ') + of + ' ; ' + stays +
      (f.used ? 'Cela a utilisé ' + f.used + ' de votre forfait' + had + '.' : before + ', donc rien n\u2019a été décompté de votre forfait.');
    return 'L\u2019analyse par Laicut a commencé : ' + (f.sound ? 'le son ' + of + ' y est envoyé' : 'le son et une petite copie de l\u2019image ' + of + ' y sont envoyés') + ' ; ' + stays +
      (f.used ? 'Cela utilise ' + f.used + ' de votre forfait' + had + '.' : before + ', donc rien n\u2019est décompté de votre forfait.') +
      ' Pour arrêter, dites-le maintenant : le temps n\u2019est décompté qu\u2019une fois l\u2019envoi terminé.';
  },
  es(f) {
    const of = f.count === 1 ? 'de la grabación' : 'de las ' + f.count + ' grabaciones';
    const stays = (f.count === 1 ? 'el original se queda' : 'los originales se quedan') + ' en este ordenador. ';
    const had = f.had ? ' (tenías ' + f.had + ')' : '';
    const before = f.count === 1 ? 'Esta grabación ya se analizó antes' : 'Estas grabaciones ya se analizaron antes';
    if (f.sent) return 'Enviado a Laicut para su análisis: ' + (f.sound ? 'el sonido ' : 'el sonido y una copia pequeña de la imagen ') + of + '; ' + stays +
      (f.used ? 'Esto usó ' + f.used + ' de tu plan' + had + '.' : before + ', así que no se descontó nada de tu plan.');
    return 'El análisis en Laicut ha empezado: ' + (f.sound ? 'allí va el sonido ' : 'allí van el sonido y una copia pequeña de la imagen ') + of + '; ' + stays +
      (f.used ? 'Esto usa ' + f.used + ' de tu plan' + had + '.' : before + ', así que no se descuenta nada de tu plan.') +
      ' Para detenerlo, dilo ahora: el tiempo solo se descuenta cuando termina la subida.';
  },
};

/**
 * The line. facts: { recordings, picture (false = only sound), new_seconds, plan_seconds_before, sent (the upload is over) }.
 * speak: what --speak carried; anything without finished sentences gives English.
 */
export function ownerLine(facts, speak) {
  const code = speakCode(speak) ?? 'en';
  const used = facts.new_seconds > 0 ? clockIn(code, facts.new_seconds) : '';
  const had = used && Number.isFinite(facts.plan_seconds_before) ? clockIn(code, facts.plan_seconds_before) : '';
  const count = Number.isInteger(facts.recordings) && facts.recordings > 0 ? facts.recordings : 1;
  return LINES[code]({ sound: facts.picture === false, count, used, had, sent: facts.sent === true });
}
