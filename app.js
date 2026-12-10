/* دفتر ديون محمود ناجي */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, sendEmailVerification, sendPasswordResetEmail, signOut, updateProfile } from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, doc, onSnapshot, query, where, orderBy, limit, getDoc, getDocs, getDocsFromServer, setDoc, updateDoc, writeBatch, increment, serverTimestamp } from 'https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js';

const firebaseConfig = {
  apiKey: 'AIzaSyC0uCwr95QSdzf1Un1LnOq6qzpoB5WUdWY',
  authDomain: 'mahmoud-naji-ledger.firebaseapp.com',
  projectId: 'mahmoud-naji-ledger',
  storageBucket: 'mahmoud-naji-ledger.firebasestorage.app',
  messagingSenderId: '545846244655',
  appId: '1:545846244655:web:0501664aced621ff741dda'
};
// SHA-256 of the owner's login email. The email itself lives only in the Firestore rules.
const OWNER_HASH = 'bb7ca11e85c74b7b28be539272ee4a271fcb08d0a77ef9aa0dd29995c58ace88';

const fbApp = initializeApp(firebaseConfig);
const auth = getAuth(fbApp);
auth.languageCode = 'ar';
const fs = initializeFirestore(fbApp, {localCache: persistentLocalCache({tabManager: persistentMultipleTabManager()})});

/* ---------- constants ---------- */
const ROLES = {owner: 'المدير', supervisor: 'مشرف', staff: 'موظف'};
const PERMS = [
  {k: 'balances', l: 'عرض أرصدة جميع الزبائن', s: 'رصيد كل زبون في القائمة. بدونها يظهر له رصيد الزبون الذي يفتحه فقط.'},
  {k: 'totals', l: 'عرض مجموع الديون', s: 'المجموع أعلى قائمة الزبائن وأعلى صفحتي الشركات والديون الخاصة.'},
  {k: 'companies', l: 'عرض صفحة الشركات', s: 'حسابات الشركات، مع تسجيل قوائم ودفعات تنتظر موافقتك.'},
  {k: 'private', l: 'عرض الديون الخاصة', s: 'حسابات الديون الخاصة، مع تسجيل حركات تنتظر موافقتك.'},
  {k: 'reports', l: 'التقارير وتنزيل ملف الإكسل', s: 'جرد اليوم وتقرير الشهر. تنزيل ملف الإكسل يحتاج معها صلاحيتي الأرصدة ومجموع الديون، لأن الملف فيه رصيد كل زبون.'},
  {k: 'edit', l: 'تعديل الحركات قبل موافقتك', s: 'المبلغ والمادة والتاريخ، ويُسجَّل كل تعديل في السجل.'},
  {k: 'customers', l: 'تعديل بيانات الزبائن', s: 'الاسم والرقم والمنطقة.'},
  {k: 'messages', l: 'إرسال رسائل واتساب للزبائن', s: 'التذكير وكشف الحساب ووصل الدين والتسديد، وكشف حساب الشركات والديون الخاصة لمن يراها. تُرسل الرسالة من واتساب هاتفه.'}
];
// what the owner switches on, per staff member, for the notifications on his phone; the approval of his own requests
// reaches him always. They came after «إشعارات الديون والتسديدات» (perms.notify), which still counts as both until the
// owner sets either.
const NOTIFY_PERMS = [
  {k: 'nPay', l: 'التسديدات', s: 'إشعار بكل تسديد من أي زبون بعد اعتماده.'},
  {k: 'nDebt', l: 'الديون الجديدة', s: 'إشعار بكل دين جديد على أي زبون بعد اعتماده.'},
  // sent each morning by the notifications script (Late.gs): the customers whose last debt passed 30 days
  {k: 'nLate', l: 'المتأخرون أكثر من 30 يوما', s: 'إشعار كل صباح بكل زبون مر 30 يوما على آخر دين عليه. يرى المبالغ إذا كانت عنده صلاحية الأرصدة.'}
];
const nPerm = (u, k) => !!u && (u.role === 'owner' || (!!u.perms && (u.perms[k] === true || ((k === 'nPay' || k === 'nDebt') && u.perms[k] === undefined && u.perms.notify === true))));
const PERM_SHORT = {balances: 'الأرصدة', totals: 'مجموع الديون', companies: 'الشركات', private: 'الديون الخاصة', reports: 'التقارير', edit: 'تعديل الحركات', customers: 'بيانات الزبائن', messages: 'رسائل الواتساب', notify: 'الإشعارات', nPay: 'إشعار التسديدات', nDebt: 'إشعار الديون الجديدة', nLate: 'إشعار المتأخرين'};
const PRESETS = {
  supervisor: {balances: true, totals: false, companies: false, private: false, reports: true, edit: true, customers: true, messages: false, nPay: false, nDebt: false, nLate: false},
  staff: {balances: false, totals: false, companies: false, private: false, reports: false, edit: false, customers: false, messages: false, nPay: false, nDebt: false, nLate: false}
};
// the database rules take a new staff account only with exactly these five, all off; «totals», «companies»,
// «private», «nPay», «nDebt» and «nLate» came later and a missing permission counts as off
const SIGNUP_PERMS = {balances: false, reports: false, edit: false, customers: false, messages: false};
const OWNER_ONLY = ['الموافقة والرفض', 'حذف الحركات', 'تعديل الأرصدة وحذف الزبائن والشركات والحسابات الخاصة', 'سقف الدين للزبائن', 'تفعيل الموظفين وتحديد صلاحياتهم وإزالة حساباتهم'];
const CUR = {IQD: 'د.ع', USD: '$'};
const CUR_WORD = {IQD: 'دينار', USD: 'دولار'};
const MONTHS = ['كانون الثاني', 'شباط', 'آذار', 'نيسان', 'أيار', 'حزيران', 'تموز', 'آب', 'أيلول', 'تشرين الأول', 'تشرين الثاني', 'كانون الأول'];
const MONTHS_SHORT = ['ك2', 'شباط', 'آذار', 'نيسان', 'أيار', 'حزيران', 'تموز', 'آب', 'أيلول', 'ت1', 'ت2', 'ك1'];
const WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const STATUS = {approved: 'مقبولة', pending: 'بانتظار الموافقة', rejected: 'مرفوضة', deleted: 'محذوفة'};
const SHOP_DEFAULT = {name: 'محمود ناجي', phone: '', nextCode: 2};
// Two-way books: the companies' accounts and the private debts. Every account in them runs both ways: bal > 0 they owe
// us (لنا / لي), bal < 0 we owe them (علينا / عليّ). Invoices and loans (inv) carry a due date; payments settle whichever
// side is open. The two books share every screen, form and write; BOOK says where each one lives and how it speaks.
const CO_TYPES = {
  buy: {l: 'قائمة شراء', s: 'استلمنا بضاعة بالآجل', sign: -1, inv: true},
  paid: {l: 'دفعة مسددة', s: 'دفعنا مبلغاً للشركة', sign: 1, inv: false},
  sell: {l: 'قائمة بيع', s: 'سلّمنا بضاعة بالآجل', sign: 1, inv: true},
  recv: {l: 'دفعة مستلمة', s: 'استلمنا مبلغاً من الشركة', sign: -1, inv: false}
};
const PV_TYPES = {
  lend: {l: 'إقراض', s: 'أقرضته مبلغاً', sign: 1, inv: true},
  recv: {l: 'دفعة مستلمة', s: 'استلمت منه مبلغاً', sign: -1, inv: false},
  borrow: {l: 'اقتراض', s: 'اقترضت منه مبلغاً', sign: -1, inv: true},
  repay: {l: 'دفعة مسددة', s: 'سددت له مبلغاً', sign: 1, inv: false}
};
const bookState = () => ({list: [], byId: {}, ready: false, blocked: false, pending: [], entries: null, myPending: [], myRejected: []});
const BOOK = {
  co: {id: 'co', key: 'coid', nameKey: 'coname', col: 'companies', ecol: 'centries', perm: 'companies', tab: 'companies', view: 'company',
    types: CO_TYPES, order: ['buy', 'paid', 'sell', 'recv'], open: {in: 'sell', out: 'buy'}, invNo: true, icon: 'building',
    st: bookState(), ui: {q: '', filter: 'all'}, subs: [],
    t: {title: 'الشركات', in: 'لنا', out: 'علينا', dueIn: 'سدادهم', dueOut: 'سدادنا', fab: 'شركة جديدة', account: 'حساب الشركة',
      totals: 'مجموع حسابات الشركات', totIn: 'مستحقاتنا لدى الشركات', totOut: 'مستحقات الشركات علينا',
      noMatch: 'لا توجد شركة بهذا الاسم.', addAs: 'كشركة جديدة', none: 'لا توجد شركات بعد. اضغط «شركة جديدة» لإضافة أول شركة مع رصيدها السابق.',
      noneHere: 'لا توجد شركات في هذه القائمة.', firstEntry: 'لا توجد حركات بعد. سجّل أول قائمة أو دفعة من الأزرار أعلاه.',
      rulesOwner: 'تحتاج صفحة الشركات إلى تحديث قواعد الحماية في Firebase. بعد التحديث، اضغط «إعادة المحاولة».',
      rulesStaff: 'صفحة الشركات غير جاهزة بعد. يرجى مراجعة المدير.',
      kind: 'حساب شركة', same: 'للشركة نفسها', who: 'الشركة', reasons: ['المبلغ غير صحيح', 'الشركة غير صحيحة', 'مكررة', 'رقم القائمة غير صحيح'],
      formNew: 'شركة جديدة', formEdit: 'تعديل الشركة', nameL: 'اسم الشركة', namePh: 'مثلاً: شركة الريم', notePh: 'مثلاً: اسم المندوب',
      nameMissing: 'أدخل اسم الشركة.', dup: 'توجد شركة بالاسم نفسه', dupAgain: 'إذا كانت شركة أخرى، اضغط «إضافة» مرة أخرى.',
      added: 'تمت إضافة الشركة', saved: 'تم حفظ بيانات الشركة', invNote: 'المادة', invNotePh: 'مثلاً: 10 كارتون شامبو',
      dueAfter: 'يجب أن يكون موعد التسديد بعد تاريخ القائمة.', approved: 'تمت الموافقة واحتُسبت على الشركة',
      acc: n => n, logAdd: n => `أضاف الشركة ${n}`, logEdit: n => `عدّل بيانات الشركة ${n}`, fallback: 'شركة',
      sheet: 'الشركات', sheetEntries: 'حركات الشركات', colName: 'الشركة',
      rm: {title: n => `حذف الشركة ${n}؟`, removed: n => `تم حذف الشركة ${n}`, back: n => `استُعيدت الشركة ${n}`, withEntries: 'مع حركاتها',
        lead: 'ستُحذف الشركة مع جميع حركاتها من القائمة والمجاميع.', note: 'يبقى الحذف مسجّلاً في سجل الحركات، ويمكنك استعادة الشركة مع حركاتها من هناك.',
        waiting: 'لهذه الشركة حركات بانتظار موافقتك. وافق عليها أو ارفضها أولاً، ثم احذف الشركة.', btn: 'حذف الشركة',
        offline: 'يتطلب حذف الشركة اتصالاً بالإنترنت.', offlineBack: 'تتطلب استعادة الشركة اتصالاً بالإنترنت', gone: 'تم حذف هذه الشركة.',
        late: 'هذه الشركة محذوفة. استعدها من سجل الحركات قبل الموافقة، أو ارفض الحركة.', away: 'هذه الحركة لشركة محذوفة، وتعود معها عند استعادتها من سجل الحركات',
        already: 'هذه الشركة موجودة في القائمة أصلاً', logRemove: n => `حذف الشركة ${n}`, logRestore: n => `استعاد الشركة ${n}`, was: 'وكان حسابها'},
      // the WhatsApp statement, worded to the company: what each entry was for them, and what is due each way
      msg: {head: n => `كشف حساب ${n} لدى ${st.shop.name}`, buy: 'قائمة شراء منكم', paid: 'دفعة مسددة لكم', sell: 'قائمة بيع لكم', recv: 'دفعة مستلمة منكم',
        openIn: 'دين عليكم', openOut: 'دين لكم', dueIn: 'الرصيد المستحق عليكم', dueOut: 'الرصيد المستحق لكم', shop: true,
        noPhone: 'لا يوجد رقم لهذه الشركة، لذا سيطلب منك واتساب اختيار المحادثة بنفسك. يمكنك إضافة رقمها من «تعديل».'}}},
  pv: {id: 'pv', key: 'pid', nameKey: 'pname', col: 'privates', ecol: 'pentries', perm: 'private', tab: 'private', view: 'person',
    types: PV_TYPES, order: ['lend', 'recv', 'borrow', 'repay'], open: {in: 'lend', out: 'borrow'}, invNo: false, icon: 'lock',
    st: bookState(), ui: {q: '', filter: 'all'}, subs: [],
    t: {title: 'ديون خاصة', in: 'لي', out: 'عليّ', dueIn: 'تحصيلي', dueOut: 'سدادي', fab: 'شخص جديد', account: 'الحساب الخاص',
      totals: 'مجموع الديون الخاصة', totIn: 'مستحقاتي لدى الآخرين', totOut: 'مستحقات الآخرين عليّ',
      noMatch: 'لا يوجد شخص بهذا الاسم.', addAs: 'كشخص جديد', none: 'لا توجد ديون خاصة بعد. اضغط «شخص جديد» لإضافة أول شخص مع رصيده السابق.',
      noneHere: 'لا يوجد أشخاص في هذه القائمة.', firstEntry: 'لا توجد حركات بعد. سجّل أول حركة من الأزرار أعلاه.',
      rulesOwner: 'تحتاج صفحة الديون الخاصة إلى تحديث قواعد الحماية في Firebase. بعد التحديث، اضغط «إعادة المحاولة».',
      rulesStaff: 'صفحة الديون الخاصة غير جاهزة بعد. يرجى مراجعة المدير.',
      kind: 'دين خاص', same: 'للشخص نفسه', who: 'الحساب', reasons: ['المبلغ غير صحيح', 'الشخص غير صحيح', 'مكررة'],
      formNew: 'شخص جديد', formEdit: 'تعديل البيانات', nameL: 'الاسم', namePh: 'مثلاً: أبو أحمد', notePh: 'مثلاً: صديق، أو قريب',
      nameMissing: 'أدخل الاسم.', dup: 'يوجد شخص بالاسم نفسه', dupAgain: 'إذا كان شخصاً آخر، اضغط «إضافة» مرة أخرى.',
      added: 'تمت الإضافة', saved: 'تم حفظ البيانات', invNote: 'ملاحظة', invNotePh: 'مثلاً: سلفة',
      dueAfter: 'يجب أن يكون موعد التسديد بعد تاريخ الحركة.', approved: 'تمت الموافقة واحتُسبت على الحساب',
      acc: n => `${n} (ديون خاصة)`, logAdd: n => `أضاف ${n} إلى الديون الخاصة`, logEdit: n => `عدّل بيانات ${n} في الديون الخاصة`, fallback: 'شخص',
      sheet: 'ديون خاصة', sheetEntries: 'حركات الديون الخاصة', colName: 'الاسم',
      rm: {title: n => `حذف حساب ${n}؟`, removed: n => `تم حذف حساب ${n}`, back: n => `استُعيد حساب ${n}`, withEntries: 'مع حركاته',
        lead: 'سيُحذف الحساب مع جميع حركاته من الديون الخاصة ومجاميعها.', note: 'يبقى الحذف مسجّلاً في سجل الحركات، ويمكنك استعادة الحساب مع حركاته من هناك.',
        waiting: 'لهذا الحساب حركات بانتظار موافقتك. وافق عليها أو ارفضها أولاً، ثم احذف الحساب.', btn: 'حذف الحساب',
        offline: 'يتطلب حذف الحساب اتصالاً بالإنترنت.', offlineBack: 'تتطلب استعادة الحساب اتصالاً بالإنترنت', gone: 'تم حذف هذا الحساب.',
        late: 'هذا الحساب محذوف. استعده من سجل الحركات قبل الموافقة، أو ارفض الحركة.', away: 'هذه الحركة لحساب محذوف، وتعود معه عند استعادته من سجل الحركات',
        already: 'هذا الحساب موجود في القائمة أصلاً', logRemove: n => `حذف حساب ${n} من الديون الخاصة`, logRestore: n => `استعاد حساب ${n} إلى الديون الخاصة`, was: 'وكان رصيده'},
      // personal, so without the shop's name and number
      msg: {head: n => `كشف حساب ${n}`, lend: 'قرض لك', recv: 'دفعة مستلمة منك', borrow: 'قرض منك', repay: 'دفعة مسددة لك',
        openIn: 'دين عليك', openOut: 'دين لك', dueIn: 'الرصيد المستحق عليك', dueOut: 'الرصيد المستحق لك', shop: false,
        noPhone: 'لا يوجد رقم لهذا الشخص، لذا سيطلب منك واتساب اختيار المحادثة بنفسك. يمكنك إضافة رقمه من «تعديل».'}}}
};
const BOOKS = [BOOK.co, BOOK.pv];
const bookByView = type => BOOKS.find(B => B.view === type) || null;
for (const B of BOOKS) B.filters = {
  all: {l: 'الكل', test: () => true},
  in: {l: B.t.in, test: r => r.b.IQD > 0 || r.b.USD > 0},
  out: {l: B.t.out, test: r => r.b.IQD < 0 || r.b.USD < 0},
  late: {l: 'متأخرة', test: r => !!((r.d.in && r.d.in.late) || (r.d.out && r.d.out.late))}
};

/* ---------- icons ---------- */
const ICONS = {
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  back: '<path d="m9 18 6-6-6-6"/>',
  users: '<path d="M16 20v-1.5a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4V20"/><circle cx="9.5" cy="7.5" r="3.5"/><path d="M21 20v-1.5a4 4 0 0 0-3-3.9M15.5 4.1a3.5 3.5 0 0 1 0 6.8"/>',
  inbox: '<path d="M3 13h5l2 3h4l2-3h5"/><path d="M5.5 5h13L21 13v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5Z"/>',
  chart: '<path d="M4 20V11M10 20V5M16 20v-6M3 20h18"/>',
  more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6.5A2.5 2.5 0 0 0 13.5 4h-7A2.5 2.5 0 0 0 4 6.5v7A2.5 2.5 0 0 0 6.5 16H8"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  download: '<path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14"/>',
  bell: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4l2-2Z"/><path d="M10 21a2 2 0 0 0 4 0"/>',
  doc: '<path d="M7 3h7l5 5v13H7Z"/><path d="M14 3v5h5M10 13h6M10 17h6"/>',
  wa: '<path d="M4 20l1.3-3.8a8.2 8.2 0 1 1 3 2.9Z"/><path d="M9.3 8.6c.1 3 3 6 6.1 6.1l1.2-1.3-2-1.2-.9.8a5 5 0 0 1-2.6-2.6l.8-.9-1.2-2Z"/>',
  phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2Z"/>',
  alert: '<path d="M12 9v4M12 16.5h.01"/><path d="M10.3 4 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 4a2 2 0 0 0-3.4 0Z"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8h.01"/>',
  logout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l-5-5 5-5M5 12h11"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
  shield: '<path d="M12 3 5 6v6c0 4.4 3 7.6 7 9 4-1.4 7-4.6 7-9V6Z"/><path d="m9 12 2 2 4-4"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3M12 14.5v2.5"/>',
  store: '<path d="M4 9.5 5.5 4h13L20 9.5M4 9.5V20h16V9.5M4 9.5a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0 2.7 2.7 0 0 0 5.3 0"/><path d="M10 20v-5h4v5"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 20.5a8 8 0 0 1 16 0"/>',
  cloud: '<path d="M7 18a4.5 4.5 0 0 1-.6-9A6 6 0 0 1 18 9.5a4.3 4.3 0 0 1-.5 8.5Z"/><path d="m4 4 16 16"/>',
  phoneapp: '<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
  building: '<path d="M5 21V4.5A1.5 1.5 0 0 1 6.5 3h7A1.5 1.5 0 0 1 15 4.5V21"/><path d="M15 9h3.5a1.5 1.5 0 0 1 1.5 1.5V21M3 21h18M8.5 7h3M8.5 11h3M8.5 15h3"/>'
};
const ic = (n, cls) => `<svg class="ic${cls ? ' ' + cls : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n]}</svg>`;

/* ---------- utils ---------- */
const $ = (s, r) => (r || document).querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const pad = n => String(n).padStart(2, '0');
const isoOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseISO = iso => { const p = String(iso).split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); };
const todayISO = () => isoOf(new Date());
const addDays = (iso, n) => { const d = parseISO(iso); d.setDate(d.getDate() + n); return isoOf(d); };
const daysBetween = (a, b) => Math.round((parseISO(b) - parseISO(a)) / 864e5);
const toLatin = s => String(s == null ? '' : s).replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x6F0));
const norm = s => toLatin(s).toLowerCase().replace(/[ً-ْـ]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ').trim();
// st.customers, and so every list of them, is kept in Arabic alphabetical order (ا ب ت ث …);
// أ/إ/آ count as ا, the same as the search, and the area decides between two customers with one name
const AR_ORDER = new Intl.Collator('ar', {numeric: true});
const nameOrder = (a, b) => AR_ORDER.compare(norm(a.name), norm(b.name)) || AR_ORDER.compare(norm(a.note), norm(b.note));
const initial = name => (String(name || '').trim().charAt(0) || '؟');
const noTag = no => `#${no || ''}`;
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
async function sha256(text){
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}
function fmtNum(n, cur){
  const v = Math.abs(Number(n) || 0);
  if (cur === 'USD') return v.toLocaleString('en-US', {maximumFractionDigits: 2});
  return Math.round(v).toLocaleString('en-US');
}
const amt = (n, cur, cls) => `<span class="amt${cls ? ' ' + cls : ''}">${fmtNum(n, cur)}<span class="cur">${CUR[cur]}</span></span>`;
const amtText = (n, cur) => `${fmtNum(n, cur)} ${CUR[cur]}`;
const amtMsg = (n, cur) => `${fmtNum(n, cur)} ${CUR_WORD[cur]}`;
function parseAmount(s){
  s = toLatin(s).replace(/[,،٬\s]/g, '').replace(/٫/g, '.');
  if (!s) return NaN;
  const n = Number(s);
  return isFinite(n) ? n : NaN;
}
function fmtDate(iso, withYear){
  if (!iso) return '';
  const d = parseISO(iso), y = d.getFullYear();
  const showY = withYear === undefined ? y !== new Date().getFullYear() : withYear;
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${showY ? ' ' + y : ''}`;
}
function fmtTime(ts){ const d = new Date(ts); let h = d.getHours(); const ap = h < 12 ? 'ص' : 'م'; h = h % 12 || 12; return `${h}:${pad(d.getMinutes())} ${ap}`; }
// Arabic counting: 3–10 take the plural, 11–99 the singular with tanween («30 يوماً»), 100, 200… the plain singular («100 يوم»)
function daysAr(n){ n = Math.abs(n); if (n === 1) return 'يوم'; if (n === 2) return 'يومين'; const r = n % 100; if (r >= 3 && r <= 10) return `${n} أيام`; if (r >= 11) return `${n} يوماً`; return `${n} يوم`; }
function relDay(iso){ const diff = daysBetween(iso, todayISO()); if (diff === 0) return 'اليوم'; if (diff === 1) return 'أمس'; if (diff > 1 && diff < 30) return `قبل ${daysAr(diff)}`; return fmtDate(iso); }
const fmtStamp = ts => { const iso = isoOf(new Date(ts)); const diff = daysBetween(iso, todayISO()); const day = diff === 0 ? 'اليوم' : diff === 1 ? 'أمس' : fmtDate(iso); return `${day}، ${fmtTime(ts)}`; };
const stampISO = ts => { if (!ts) return ''; const d = new Date(ts); return `${isoOf(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
function countAr(n, one, two, few, many){ if (n === 1) return one; if (n === 2) return two; const r = n % 100; if (r >= 3 && r <= 10) return `${n} ${few}`; if (r >= 11) return `${n} ${many}`; return `${n} ${many.replace(/اً(?=\s|$)/g, '')}`; }
function amountWords(n, cur){
  if (!(n > 0)) return '';
  if (cur === 'USD') return `${fmtNum(n, 'USD')} دولار`;
  n = Math.round(n);
  const m = Math.floor(n / 1e6), k = Math.floor((n % 1e6) / 1000), r = n % 1000, parts = [];
  if (m) parts.push(m === 1 ? 'مليون' : m === 2 ? 'مليونان' : `${m.toLocaleString('en-US')} مليون`);
  if (k) parts.push(k === 1 ? 'ألف' : k === 2 ? 'ألفان' : `${k} ألف`);
  if (r) parts.push(String(r));
  return parts.join(' و ') + ' دينار';
}
function dueText(d){ if (d.late) return `متأخر ${daysAr(-d.days)}`; if (d.days === 0) return 'يستحق اليوم'; return `يستحق بعد ${daysAr(d.days)}`; }
const appLink = () => location.origin + location.pathname.replace(/index\.html$/, '');
const isStandalone = () => (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;

/* ---------- state ---------- */
const st = {
  phase: 'boot', me: null, creating: false, signupName: '', fatal: '',
  users: [], usersById: {}, shop: Object.assign({}, SHOP_DEFAULT),
  customers: [], custById: {}, custReady: false,
  pending: [], cache: new Map(),
  custEntries: null, myPending: [], myRejected: [], today: null, month: null, monthKey: '', logList: null,
  online: navigator.onLine, inflight: 0
};
const ui = {tab: 'customers', view: null, q: '', filter: 'all', reportTab: 'today', monthOffset: 0, agingF: 'all', scroll: {}, authMode: 'login'};
let sheetState = null;

const me = () => st.me;
const userById = id => st.usersById[id];
const uname = id => (st.usersById[id] || {}).name || 'مستخدم';
const ownerUser = () => st.users.find(u => u.role === 'owner');
const ownerName = () => (ownerUser() || {}).name || 'المدير';
const cust = id => st.custById[id];
const ent = id => st.cache.get(id);
const has = (u, k) => !!u && (u.role === 'owner' || !!(u.perms && u.perms[k]));
const can = {
  seeBalances: u => has(u, 'balances'),
  seeTotals: u => has(u, 'totals'),
  book: (B, u) => has(u, B.perm),
  editParty: (B, u) => has(u, B.perm) && has(u, 'customers'),
  reports: u => has(u, 'reports'),
  // the age of the debts shows every customer's open debts and their sum
  aging: u => has(u, 'totals') && has(u, 'balances'),
  // the Excel file holds every customer's balance, so their total too
  exportAll: u => has(u, 'reports') && has(u, 'totals') && has(u, 'balances'),
  approve: u => !!u && u.role === 'owner',
  // a balance correction is never edited: deleting it puts the balance back, and «تعديل الرصيد» sets it again
  editEntry: (u, e) => !e.adjust && e.status !== 'deleted' && e.status !== 'rejected' && (u.role === 'owner' || (has(u, 'edit') && e.status === 'pending')),
  deleteEntry: (u, e) => u.role === 'owner' && e.status !== 'deleted',
  editCustomer: u => has(u, 'customers'),
  setLimit: u => !!u && u.role === 'owner',
  adjust: u => !!u && u.role === 'owner',
  removeAccount: u => !!u && u.role === 'owner',
  message: u => has(u, 'messages')
};

/* ---------- ledger maths ---------- */
const sortChrono = (a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : (a.at || 0) - (b.at || 0);
const effect = e => e.type === 'debt' ? e.amount : -e.amount;
// Payments settle the oldest debts first; the earliest due date among debts still open is the customer's due date.
function summarize(list){
  const approved = list.filter(e => e.status === 'approved').sort(sortChrono);
  const b = {IQD: 0, USD: 0};
  for (const e of approved) b[e.cur] = r2(b[e.cur] + effect(e));
  let due = null;
  for (const cur of ['IQD', 'USD']) {
    const L = approved.filter(e => e.cur === cur);
    let paid = L.filter(e => e.type === 'pay').reduce((s, e) => s + e.amount, 0);
    for (const e of L) {
      if (e.type !== 'debt') continue;
      if (paid >= e.amount) { paid -= e.amount; continue; }
      paid = 0;
      if (e.due && (!due || e.due < due)) due = e.due;
    }
  }
  return {bal: b, due};
}
const custList = cid => st.custEntries && st.custEntries.cid === cid && st.custEntries.loaded ? st.custEntries.list : null;
function bal(cid){
  const L = custList(cid); if (L) return summarize(L).bal;
  const c = cust(cid) || {}; const b = c.bal || {};
  return {IQD: r2(b.IQD || 0), USD: r2(b.USD || 0)};
}
function pend(cid, list){
  const p = {debt: {IQD: 0, USD: 0}, pay: {IQD: 0, USD: 0}, n: 0};
  for (const e of (list || st.pending)) if (e.cid === cid && e.status === 'pending') { p[e.type][e.cur] += e.amount; p.n++; }
  return p;
}
function dueFrom(due, b){ if (!due || !(b.IQD > 0 || b.USD > 0)) return null; const days = daysBetween(todayISO(), due); return {due, days, late: days < 0}; }
function dueInfo(cid){ const L = custList(cid); if (L) { const s = summarize(L); return dueFrom(s.due, s.bal); } return dueFrom((cust(cid) || {}).due, bal(cid)); }
function lastAt(cid){ const c = cust(cid) || {}; let t = c.lastAt || c.createdAt || 0; for (const e of st.pending) if (e.cid === cid && e.at > t) t = e.at; return t; }
function lastCur(cid){
  const L = custList(cid);
  if (L && L.length) return L.slice().sort((a, b) => (b.at || 0) - (a.at || 0))[0].cur;
  const b = bal(cid); return b.USD > 0 && b.IQD <= 0 ? 'USD' : 'IQD';
}
function totals(){
  const t = {IQD: 0, USD: 0, owed: 0, late: 0};
  for (const c of st.customers) {
    const b = bal(c.id);
    if (b.IQD > 0) t.IQD += b.IQD;
    if (b.USD > 0) t.USD += b.USD;
    if (b.IQD > 0 || b.USD > 0) t.owed++;
    const d = dueInfo(c.id); if (d && d.late) t.late++;
  }
  t.USD = r2(t.USD);
  return t;
}
function limitCheck(cid, cur, add, excludeId){
  const c = cust(cid); if (!c) return null;
  const lim = cur === 'IQD' ? c.limitIQD : c.limitUSD;
  if (!lim) return null;
  let pendingDebt = 0;
  const src = custList(cid) || st.pending;
  for (const e of src) if (e.cid === cid && e.status === 'pending' && e.type === 'debt' && e.cur === cur && e.id !== excludeId) pendingDebt += e.amount;
  const projected = r2(bal(cid)[cur] + pendingDebt + add);
  return projected > lim ? {lim, projected, over: r2(projected - lim), cur} : null;
}

/* two-way books: the same ledger, both ways */
const party = (B, id) => B.st.byId[id];
const bookOf = e => !e ? null : e.coid ? BOOK.co : e.pid ? BOOK.pv : null;
const bEffect = e => { const B = bookOf(e), T = B && B.types[e.type]; return (T ? T.sign : 0) * e.amount; };
// Per currency, the side the balance leans to is settled oldest first by everything on the other side;
// the earliest due date among its invoices still open is when that side is due (dueIn: theirs, dueOut: ours).
function bSummarize(list){
  const approved = list.filter(e => e.status === 'approved').sort(sortChrono);
  const b = {IQD: 0, USD: 0}, due = {1: null, '-1': null};
  for (const e of approved) b[e.cur] = r2(b[e.cur] + bEffect(e));
  for (const cur of ['IQD', 'USD']) {
    const s = Math.sign(b[cur]); if (!s) continue;
    const L = approved.filter(e => e.cur === cur);
    let other = r2(L.filter(e => Math.sign(bEffect(e)) === -s).reduce((t, e) => t + e.amount, 0));
    for (const e of L) {
      if (Math.sign(bEffect(e)) !== s) continue;
      if (other >= e.amount) { other = r2(other - e.amount); continue; }
      other = 0;
      if (bookOf(e).types[e.type].inv && e.due && (!due[s] || e.due < due[s])) due[s] = e.due;
    }
  }
  return {bal: b, dueIn: due[1], dueOut: due[-1]};
}
const bList = (B, id) => B.st.entries && B.st.entries.id === id && B.st.entries.loaded ? B.st.entries.list : null;
function bBal(B, id){
  const L = bList(B, id); if (L) return bSummarize(L).bal;
  const c = party(B, id) || {}; const b = c.bal || {};
  return {IQD: r2(b.IQD || 0), USD: r2(b.USD || 0)};
}
const dueOf = due => { if (!due) return null; const days = daysBetween(todayISO(), due); return {due, days, late: days < 0}; };
function bDueInfo(B, id){
  const L = bList(B, id);
  if (L) { const s = bSummarize(L); return {in: dueOf(s.dueIn), out: dueOf(s.dueOut)}; }
  const c = party(B, id) || {}, b = bBal(B, id);
  return {in: b.IQD > 0 || b.USD > 0 ? dueOf(c.dueIn) : null, out: b.IQD < 0 || b.USD < 0 ? dueOf(c.dueOut) : null};
}
const bPendList = (B, id, list) => (list || B.st.pending).filter(e => e[B.key] === id && e.status === 'pending');
function bLastAt(B, id){ const c = party(B, id) || {}; let t = c.lastAt || c.createdAt || 0; for (const e of B.st.pending) if (e[B.key] === id && e.at > t) t = e.at; return t; }
function bLastCur(B, id){
  const L = bList(B, id);
  if (L && L.length) return L.slice().sort((a, b) => (b.at || 0) - (a.at || 0))[0].cur;
  const b = bBal(B, id); return b.USD && !b.IQD ? 'USD' : 'IQD';
}
function bTotals(B){
  const t = {in: {IQD: 0, USD: 0}, out: {IQD: 0, USD: 0}};
  for (const c of B.st.list) {
    const b = bBal(B, c.id);
    for (const cur of ['IQD', 'USD']) { if (b[cur] > 0) t.in[cur] += b[cur]; else if (b[cur] < 0) t.out[cur] -= b[cur]; }
  }
  for (const k of ['in', 'out']) for (const cur of ['IQD', 'USD']) t[k][cur] = r2(t[k][cur]);
  return t;
}
// one entry of any ledger: whose account it is and what it was
const partyName = e => { const B = bookOf(e); return (B ? (party(B, e[B.key]) || {}).name : (cust(e.cid) || {}).name) || ''; };
// A balance correction («تعديل الرصيد», owner only) is stored as a debt when it raises the balance and as a payment when
// it lowers it, so every sum and the statement still add up. It is marked adjust: it sends no WhatsApp message, stays out
// of the day and month reports, and is named for what it did.
const adjLabel = type => `تسوية رصيد (${type === 'debt' ? 'زيادة' : 'تخفيض'})`;
const entryLabel = e => { const B = bookOf(e);
  if (!B) return e.adjust ? adjLabel(e.type) : e.type === 'debt' ? 'دين' : 'تسديد';
  return e.opening ? `رصيد سابق: ${bEffect(e) > 0 ? B.t.in : B.t.out}` : (B.types[e.type] || {}).l || ''; };
const isInvoice = e => { const B = bookOf(e); return B ? !!(B.types[e.type] || {}).inv : e.type === 'debt'; };
const bRunText = (B, v, cur) => v > 0 ? `${B.t.in} ${amtText(v, cur)}` : v < 0 ? `${B.t.out} ${amtText(-v, cur)}` : 'مسدّد';
const balText = (v, cur) => v < 0 ? `له ${amtText(-v, cur)}` : amtText(v, cur);
// an entry sent from a phone that was offline when its account was removed: it can be rejected, not counted
const accountGone = e => { const A = accountOf(e); return !!(A.get(e[A.key]) || {}).archived; };

/* ---------- writes ---------- */
const col = name => collection(fs, name);
const ref = (name, id) => doc(fs, name, id);
function commit(batch, after){
  st.inflight++;
  batch.commit().then(() => { st.inflight--; if (after) after(); }, err => { st.inflight--; toastErr(err); });
}
function logOf(type, e, extra){
  const B = bookOf(e);
  return Object.assign({at: Date.now(), by: me().id, type,
    eid: e ? e.id || null : null, cid: e && !B ? e.cid : null, cname: e && !B ? ((cust(e.cid) || {}).name || '') : '',
    etype: e ? e.type : null, amount: e ? e.amount : null, cur: e ? e.cur : null, no: e ? e.no || null : null},
    B ? Object.assign({[B.key]: e[B.key], [B.nameKey]: (party(B, e[B.key]) || {}).name || ''}, e.opening ? {opening: true} : null) : null,
    e && !B && e.adjust ? {adjust: true} : null, extra || {});
}
// every ledger's entries share the writes below; KIND says where each one lives
const KIND = {
  cust: {col: 'entries', parent: 'customers', key: 'cid', effect: e => effect(e), heal: id => recompute(id)},
  co: {col: 'centries', parent: 'companies', key: 'coid', effect: e => bEffect(e), heal: id => bRecompute(BOOK.co, id)},
  pv: {col: 'pentries', parent: 'privates', key: 'pid', effect: e => bEffect(e), heal: id => bRecompute(BOOK.pv, id)}
};
const kindOf = e => { const B = bookOf(e); return B ? KIND[B.id] : KIND.cust; };
// A log line that also carries nt (the time the database saved it) and nx is a phone notification: the owner's Google
// Apps Script reads such lines every minute and sends nx (one, or a list) to the phones concerned (see «phone
// notifications» below). wait: a request from the staff, to the owner; ok: a customer's debt or payment counted, to the
// staff the owner switched it on for; me: «تمت الموافقة على طلبك», to whoever made the request (never also its ok); no:
// «رُفض طلبك», to him too. bb, with the
// balance, goes to those who may see balances. The texts are written here, as the app words everything else.
const pushMark = (...items) => ({nt: serverTimestamp(), nx: items.length === 1 ? items[0] : items});
// what an entry was, in one line: «تسديد 100,000 د.ع من صالون ليالي», «قائمة شراء 1,000,000 د.ع من شركة الريم»
function pushWhat(e, name){
  const B = bookOf(e), a = amtText(e.amount, e.cur);
  name = name || partyName(e);
  if (!B) return e.opening ? `رصيد سابق ${a} على ${name}` : e.type === 'debt' ? `دين ${a} على ${name}` : `تسديد ${a} من ${name}`;
  const T = B.types[e.type];
  return e.opening ? `رصيد سابق ${a} ${T.sign > 0 ? B.t.in : B.t.out} — ${name}` : `${T.l} ${a} ${T.sign > 0 ? 'إلى' : 'من'} ${name}`;
}
const leftText = (e, v) => v > 0 ? `${e.type === 'pay' ? 'المتبقي' : 'الرصيد'} ${amtText(v, e.cur)}` : v < 0 ? `الرصيد: له ${amtText(-v, e.cur)}` : 'الحساب مسدّد بالكامل';
function pushWait(e, name){
  const B = bookOf(e), who = me().name;
  name = name || partyName(e);
  const b = !e.opening ? `${who} سجّل ${pushWhat(e, name)}`
    : `${who} أضاف ${name} إلى ${!B ? 'الزبائن' : B.id === 'co' ? 'الشركات' : 'الديون الخاصة'} برصيد سابق ${amtText(e.amount, e.cur)}${B ? ` ${B.types[e.type].sign > 0 ? B.t.in : B.t.out}` : ''}`;
  return {k: 'wait', t: 'طلب بانتظار موافقتك', b, go: 'approvals', tag: `w-${e.id}`};
}
function pushOk(e, after){
  const c = (cust(e.cid) || {}).name || '', b = `${amtText(e.amount, e.cur)}، سجّله ${uname(e.by)}`;
  return {k: 'ok', et: e.type, t: e.type === 'pay' ? `تسديد من ${c}` : `دين جديد على ${c}`, b, bb: `${b}. ${leftText(e, after[e.cur])}`, go: 'customer', id: e.cid, tag: `k-${e.id}`};
}
// «رُفض طلبك» with the reason; tapping it opens «طلباتي», where the rejected entry waits to be corrected
const pushNo = (e, reason) => ({k: 'no', to: e.by, t: 'رُفض طلبك', b: `${pushWhat(e)}${reason ? `. السبب: ${reason}` : ''}`, go: 'requests', tag: `n-${e.id}`});
// after: the customer's balance with this entry counted (customers only)
function pushMe(e, after){
  const B = bookOf(e), b = pushWhat(e), x = {k: 'me', to: e.by, t: 'تمت الموافقة على طلبك', b, go: B ? B.id : 'customer', id: B ? e[B.key] : e.cid, tag: `m-${e.id}`};
  if (!B && after && !e.opening) x.bb = `${b}. ${leftText(e, after[e.cur])}`;
  return x;
}
function nextReceipt(){ const m = me(); const seq = (m.seq || 0) + 1; return {seq, no: `${m.code || 0}-${String(seq).padStart(4, '0')}`}; }
function addEntry(o){
  const m = me(), now = Date.now(), isOwner = m.role === 'owner';
  const r = doc(col('entries')), {seq, no} = nextReceipt();
  const e = {cid: o.cid, no, type: o.type, amount: o.amount, cur: o.cur, note: o.note || '', date: o.date,
    due: o.type === 'debt' ? (o.due || null) : null, by: m.id, at: now, serverAt: serverTimestamp(),
    status: isOwner ? 'approved' : 'pending', edits: []};
  if (o.opening) e.opening = true;
  if (o.adjust) e.adjust = true;
  if (isOwner) { e.approvedBy = m.id; e.approvedAt = now; }
  const full = Object.assign({id: r.id}, e);
  const b = writeBatch(fs);
  b.set(r, e);
  b.update(ref('users', m.id), {seq});
  if (isOwner) b.update(ref('customers', o.cid), {[`bal.${o.cur}`]: increment(effect(e)), lastAt: now});
  const log = o.adjust ? logOf('adjust', full, {from: o.from, to: o.to, note: e.note}) : logOf('create', full, o.cname ? {cname: o.cname} : null);
  if (!isOwner) Object.assign(log, pushMark(pushWait(full, o.cname)));
  else if (!o.adjust && !o.opening) Object.assign(log, pushMark(pushOk(full, withEffect(bal(o.cid), full))));
  b.set(doc(col('log')), log);
  st.me = Object.assign({}, m, {seq});
  commit(b, isOwner ? () => recompute(o.cid) : null);
  return full;
}
function approveEntry(e){
  const K = kindOf(e), pid = e[K.key], m = me(), now = Date.now(), b = writeBatch(fs);
  b.update(ref(K.col, e.id), {status: 'approved', approvedBy: m.id, approvedAt: now});
  b.update(ref(K.parent, pid), {[`bal.${e.cur}`]: increment(K.effect(e)), lastAt: now});
  const log = logOf('approve', e), after = K === KIND.cust ? withEffect(bal(pid), e) : null, items = [];
  if (K === KIND.cust && !e.opening && !e.adjust) items.push(pushOk(e, after));
  if (e.by && e.by !== m.id) items.push(pushMe(e, after));
  if (items.length) Object.assign(log, pushMark(...items));
  b.set(doc(col('log')), log);
  commit(b, () => K.heal(pid));
  return Object.assign({}, e, {status: 'approved', approvedBy: m.id, approvedAt: now});
}
function rejectEntry(e, reason){
  const K = kindOf(e), m = me(), now = Date.now(), b = writeBatch(fs);
  b.update(ref(K.col, e.id), {status: 'rejected', rejectedBy: m.id, rejectedAt: now, reason: reason || ''});
  b.set(doc(col('log')), Object.assign(logOf('reject', e, {reason: reason || ''}), e.by && e.by !== m.id ? pushMark(pushNo(e, reason)) : null));
  commit(b);
}
function editEntry(e, patch){
  const K = kindOf(e), pid = e[K.key], changes = {};
  for (const k of ['amount', 'cur', 'note', 'date', 'due'].concat((bookOf(e) || {}).invNo ? ['invNo'] : [])) if (k in patch && patch[k] !== e[k]) changes[k] = [e[k] === undefined ? null : e[k], patch[k]];
  if (!Object.keys(changes).length) return false;
  const m = me(), now = Date.now();
  const data = {edits: (e.edits || []).concat([{by: m.id, at: now, changes}])};
  for (const k of Object.keys(changes)) data[k] = patch[k];
  const b = writeBatch(fs);
  b.update(ref(K.col, e.id), data);
  const ne = Object.assign({}, e, patch);
  if (e.status === 'approved') {
    const inc = {};
    inc[e.cur] = (inc[e.cur] || 0) - K.effect(e);
    inc[ne.cur] = (inc[ne.cur] || 0) + K.effect(ne);
    const cu = {};
    for (const c of Object.keys(inc)) if (r2(inc[c])) cu[`bal.${c}`] = increment(r2(inc[c]));
    if (Object.keys(cu).length) b.update(ref(K.parent, pid), cu);
  }
  b.set(doc(col('log')), logOf('edit', ne, {changes}));
  commit(b, e.status === 'approved' ? () => K.heal(pid) : null);
  return true;
}
function deleteEntry(e){
  const K = kindOf(e), pid = e[K.key], m = me(), now = Date.now(), b = writeBatch(fs);
  b.update(ref(K.col, e.id), {status: 'deleted', prevStatus: e.status, deletedBy: m.id, deletedAt: now});
  if (e.status === 'approved') b.update(ref(K.parent, pid), {[`bal.${e.cur}`]: increment(-K.effect(e))});
  b.set(doc(col('log')), logOf('delete', e));
  commit(b, e.status === 'approved' ? () => K.heal(pid) : null);
  return Object.assign({}, e, {status: 'deleted', prevStatus: e.status});
}
function restoreEntry(e){
  if (!e || e.status !== 'deleted') return;
  const K = kindOf(e), pid = e[K.key], m = me(), now = Date.now(), prev = e.prevStatus || 'approved', b = writeBatch(fs);
  b.update(ref(K.col, e.id), {status: prev, restoredBy: m.id, restoredAt: now});
  if (prev === 'approved') b.update(ref(K.parent, pid), {[`bal.${e.cur}`]: increment(K.effect(e))});
  b.set(doc(col('log')), logOf('restore', e));
  commit(b, prev === 'approved' ? () => K.heal(pid) : null);
}
function addCustomer(o, open){
  const m = me(), now = Date.now(), isOwner = m.role === 'owner';
  const r = doc(col('customers'));
  const c = {name: o.name, phone: o.phone || '', note: o.note || '', limitIQD: isOwner ? (o.limitIQD || 0) : 0, limitUSD: isOwner ? (o.limitUSD || 0) : 0,
    createdAt: now, createdBy: m.id, bal: {IQD: 0, USD: 0}, due: null, lastAt: now};
  if (open && isOwner) c.bal[open.cur] = open.amount;
  const b = writeBatch(fs);
  b.set(r, c);
  b.set(doc(col('log')), Object.assign(logOf('customer_add', null), {cid: r.id, cname: c.name}));
  if (open) {
    const er = doc(col('entries')), {seq, no} = nextReceipt();
    const e = {cid: r.id, no, type: 'debt', amount: open.amount, cur: open.cur, note: 'رصيد سابق من الدفتر', date: todayISO(), due: null,
      by: m.id, at: now, serverAt: serverTimestamp(), status: isOwner ? 'approved' : 'pending', edits: [], opening: true};
    if (isOwner) { e.approvedBy = m.id; e.approvedAt = now; }
    b.set(er, e);
    b.update(ref('users', m.id), {seq});
    st.me = Object.assign({}, m, {seq});
    b.set(doc(col('log')), Object.assign(logOf('create', Object.assign({id: er.id}, e)), {cname: c.name}, isOwner ? null : pushMark(pushWait(Object.assign({id: er.id}, e), c.name))));
  }
  commit(b);
  // show the new customer right away; the live snapshot replaces this copy
  const local = Object.assign({id: r.id}, c);
  if (!st.custById[r.id]) { st.custById[r.id] = local; st.customers = st.customers.concat([local]).sort(nameOrder); }
  return local;
}
function editCustomer(cid, patch){
  const c = cust(cid), data = {};
  for (const k of Object.keys(patch)) if (patch[k] !== c[k]) data[k] = patch[k];
  if (!Object.keys(data).length) return false;
  const b = writeBatch(fs);
  b.update(ref('customers', cid), data);
  b.set(doc(col('log')), Object.assign(logOf('customer_edit', null), {cid, cname: patch.name || c.name}));
  commit(b);
  return true;
}
async function recompute(cid){
  if (!me() || me().role !== 'owner') return;
  try {
    const snap = await getDocsFromServer(query(col('entries'), where('cid', '==', cid)));
    const list = []; snap.forEach(d => list.push(Object.assign({id: d.id}, d.data())));
    healWith(cid, list);
  } catch (err) { /* offline: the customer page corrects it next time it opens online */ }
}
function healWith(cid, list){
  const c = cust(cid); if (!c) return;
  const s = summarize(list), patch = {};
  const cb = c.bal || {};
  if (r2(cb.IQD || 0) !== s.bal.IQD || r2(cb.USD || 0) !== s.bal.USD) patch.bal = s.bal;
  if ((c.due || null) !== s.due) patch.due = s.due;
  if (Object.keys(patch).length) updateDoc(ref('customers', cid), patch).catch(() => {});
}
function addBookEntry(B, o){
  const m = me(), now = Date.now(), isOwner = m.role === 'owner', inv = B.types[o.type].inv;
  const r = doc(col(B.ecol)), {seq, no} = nextReceipt();
  const e = {[B.key]: o.id, no, type: o.type, amount: o.amount, cur: o.cur, note: o.note || ''};
  if (B.invNo) e.invNo = inv ? (o.invNo || '') : '';
  Object.assign(e, {date: o.date, due: inv ? (o.due || null) : null, by: m.id, at: now, serverAt: serverTimestamp(),
    status: isOwner ? 'approved' : 'pending', edits: []});
  if (isOwner) { e.approvedBy = m.id; e.approvedAt = now; }
  const full = Object.assign({id: r.id}, e);
  const b = writeBatch(fs);
  b.set(r, e);
  b.update(ref('users', m.id), {seq});
  if (isOwner) b.update(ref(B.col, o.id), {[`bal.${o.cur}`]: increment(bEffect(e)), lastAt: now});
  b.set(doc(col('log')), Object.assign(logOf('create', full), isOwner ? null : pushMark(pushWait(full))));
  st.me = Object.assign({}, m, {seq});
  commit(b, isOwner ? () => bRecompute(B, o.id) : null);
  return full;
}
// open: {amount, cur, dir} — dir 1 they owe us, -1 we owe them; it becomes one «رصيد سابق» entry
function addParty(B, o, open){
  const m = me(), now = Date.now(), isOwner = m.role === 'owner';
  const r = doc(col(B.col));
  const c = {name: o.name, phone: o.phone || '', note: o.note || '', createdAt: now, createdBy: m.id,
    bal: {IQD: 0, USD: 0}, dueIn: null, dueOut: null, lastAt: now};
  if (open && isOwner) c.bal[open.cur] = open.dir * open.amount;
  const b = writeBatch(fs);
  b.set(r, c);
  b.set(doc(col('log')), Object.assign(logOf(`${B.id}_add`, null), {[B.key]: r.id, [B.nameKey]: c.name}));
  if (open) {
    const er = doc(col(B.ecol)), {seq, no} = nextReceipt();
    const e = {[B.key]: r.id, no, type: open.dir > 0 ? B.open.in : B.open.out, amount: open.amount, cur: open.cur, note: ''};
    if (B.invNo) e.invNo = '';
    Object.assign(e, {date: todayISO(), due: null, by: m.id, at: now, serverAt: serverTimestamp(), status: isOwner ? 'approved' : 'pending', edits: [], opening: true});
    if (isOwner) { e.approvedBy = m.id; e.approvedAt = now; }
    b.set(er, e);
    b.update(ref('users', m.id), {seq});
    st.me = Object.assign({}, m, {seq});
    b.set(doc(col('log')), Object.assign(logOf('create', Object.assign({id: er.id}, e)), {[B.nameKey]: c.name}, isOwner ? null : pushMark(pushWait(Object.assign({id: er.id}, e), c.name))));
  }
  commit(b);
  // show the new account right away; the live snapshot replaces this copy
  const local = Object.assign({id: r.id}, c);
  if (!B.st.byId[r.id]) { B.st.byId[r.id] = local; B.st.list = B.st.list.concat([local]).sort(nameOrder); }
  return local;
}
function editParty(B, id, patch){
  const c = party(B, id), data = {};
  for (const k of Object.keys(patch)) if (patch[k] !== c[k]) data[k] = patch[k];
  if (!Object.keys(data).length) return false;
  const b = writeBatch(fs);
  b.update(ref(B.col, id), data);
  b.set(doc(col('log')), Object.assign(logOf(`${B.id}_edit`, null), {[B.key]: id, [B.nameKey]: patch.name || c.name}));
  commit(b);
  return true;
}
async function bRecompute(B, id){
  if (!me() || me().role !== 'owner') return;
  try {
    const snap = await getDocsFromServer(query(col(B.ecol), where(B.key, '==', id)));
    const list = []; snap.forEach(d => list.push(Object.assign({id: d.id}, d.data())));
    bHealWith(B, id, list);
  } catch (err) { /* offline: the account's page corrects it next time it opens online */ }
}
function bHealWith(B, id, list){
  const c = party(B, id); if (!c) return;
  const s = bSummarize(list), patch = {}, cb = c.bal || {};
  if (r2(cb.IQD || 0) !== s.bal.IQD || r2(cb.USD || 0) !== s.bal.USD) patch.bal = s.bal;
  if ((c.dueIn || null) !== s.dueIn) patch.dueIn = s.dueIn;
  if ((c.dueOut || null) !== s.dueOut) patch.dueOut = s.dueOut;
  if (Object.keys(patch).length) updateDoc(ref(B.col, id), patch).catch(() => {});
}
function userWrite(u, data, logExtra){
  const b = writeBatch(fs);
  b.update(ref('users', u.id), data);
  b.set(doc(col('log')), Object.assign(logOf(logExtra.type, null), logExtra, {name: u.name}));
  commit(b);
}

/* ---------- WhatsApp messages ---------- */
function balMsg(b){ const parts = []; for (const cur of ['IQD', 'USD']) if (b[cur] > 0) parts.push(amtMsg(b[cur], cur)); return parts.join(' و '); }
// an opening balance goes out as a plain debt: its note carries the book page and the owner's own notes (e.g. «لازم
// تدقيق»), and a balance correction carries the owner's reason: those stay inside the app
const custNote = e => e.opening || e.adjust ? '' : e.note;
const shopTail = () => st.shop.phone ? `\nللاستفسار: ${st.shop.phone}` : '';
function msgDebt(e, b){
  const c = cust(e.cid) || {name: ''};
  // the paper book's balance is not a new debt
  const L = [`مرحباً ${c.name}`, e.opening ? `تم تسجيل المبلغ المستحق بذمتك لدى ${st.shop.name}:` : `تم تسجيل دين جديد على حسابك لدى ${st.shop.name}:`];
  if (custNote(e)) L.push(`المادة: ${custNote(e)}`);
  L.push(`المبلغ: ${amtMsg(e.amount, e.cur)}`, `التاريخ: ${fmtDate(e.date, true)}`);
  if (e.due) L.push(`موعد التسديد: ${fmtDate(e.due, true)}`);
  L.push(`إجمالي رصيدك: ${balMsg(b) || 'لا يوجد'}`, 'شكراً لتعاملكم معنا');
  return L.join('\n') + shopTail();
}
function msgPay(e, b){
  const c = cust(e.cid) || {name: ''};
  const L = [`مرحباً ${c.name}`, 'تم استلام دفعتك، شكراً لك.', `رقم الوصل: ${e.no}`, `المبلغ: ${amtMsg(e.amount, e.cur)}`, `التاريخ: ${fmtDate(e.date, true)}`];
  const bt = balMsg(b);
  L.push(bt ? `المتبقي بذمتك: ${bt}` : 'حسابك مسدد بالكامل.', st.shop.name);
  return L.join('\n') + shopTail();
}
function msgRemind(cid){
  const c = cust(cid), d = dueInfo(cid);
  const L = [`مرحباً ${c.name}`, `نذكّرك بالمبلغ المستحق بذمتك لدى ${st.shop.name}:`, balMsg(bal(cid))];
  if (d) L.push(d.late ? `كان موعد التسديد ${fmtDate(d.due, true)}.` : `موعد التسديد ${fmtDate(d.due, true)}.`);
  L.push('نرجو التسديد في أقرب وقت، مع الشكر.');
  return L.join('\n') + shopTail();
}
// entries: the customer's entries when they are not the open customer's (the «send to all» list fetches them all at once)
function msgStatement(cid, entries){
  const c = cust(cid), all = entries || custList(cid) || [], list = all.filter(e => e.status === 'approved').sort(sortChrono).slice(-10);
  const L = [`كشف حساب ${c.name} لدى ${st.shop.name}`, ''];
  for (const e of list) { const d = parseISO(e.date), n = custNote(e); L.push(`${d.getDate()}/${d.getMonth() + 1}  ${entryLabel(e)} ${amtMsg(e.amount, e.cur)}${n ? ' (' + n + ')' : ''}`); }
  const bt = balMsg(entries ? summarize(entries).bal : bal(cid));
  // the last ten entries need not add up to it: the last line is the whole account, the number the customer goes by
  L.push('', bt ? `حسابك الكامل: ${bt}` : 'الحساب مسدد بالكامل.');
  return L.join('\n') + shopTail();
}
// a company's or a person's statement: the last ten entries, as the customers' one, then what is due each way
function bMsgStatement(B, id){
  const c = party(B, id), M = B.t.msg, list = (bList(B, id) || []).filter(e => e.status === 'approved').sort(sortChrono).slice(-10);
  const L = [M.head(c.name), ''];
  for (const e of list) {
    const d = parseISO(e.date), extra = [];
    if (e.invNo) extra.push(`رقم ${e.invNo}`);
    if (e.note && !e.opening) extra.push(e.note);
    L.push(`${d.getDate()}/${d.getMonth() + 1}  ${e.opening ? (bEffect(e) > 0 ? M.openIn : M.openOut) : M[e.type]} ${amtMsg(e.amount, e.cur)}${extra.length ? ' (' + extra.join('، ') + ')' : ''}`);
  }
  const b = bBal(B, id), due = ['IQD', 'USD'].filter(cur => b[cur]).map(cur => `${b[cur] > 0 ? M.dueIn : M.dueOut}: ${amtMsg(b[cur], cur)}`);
  L.push('', ...(due.length ? due : ['الحساب مسدد بالكامل.']));
  return L.join('\n') + (M.shop ? shopTail() : '');
}
function waPhone(phone){
  let p = toLatin(phone).replace(/\D/g, '');
  if (!p) return '';
  if (p.startsWith('00')) p = p.slice(2);
  if (p.startsWith('0')) p = '964' + p.slice(1);
  else if (p.length === 10 && p.startsWith('7')) p = '964' + p;
  return p;
}
const waHref = (c, text) => { const p = waPhone(c.phone); return `https://wa.me/${p}?text=${encodeURIComponent(text)}`; };

/* ---------- auth & status screens ---------- */
const iconImg = () => '<img class="app-icon" src="icons/icon-256.png" alt="أيقونة دفتر الديون">';
function bootView(){ return `<div class="boot">${iconImg()}<div class="spin" role="status" aria-label="جاري التحميل"></div></div>`; }
// The sign-in itself is kept on the phone by Firebase (local persistence): after the first time the app opens
// straight in. The email is also remembered for the login form, and the fields are marked so the phone's
// password manager offers to save and fill them.
const EMAIL_KEY = 'daftar-email';
const savedEmail = () => { try { return localStorage.getItem(EMAIL_KEY) || ''; } catch (err) { return ''; } };
const rememberEmail = email => { try { localStorage.setItem(EMAIL_KEY, email); } catch (err) {} };
function authView(){
  const su = ui.authMode === 'signup';
  return `<section class="login">${iconImg()}
    <div class="brandname"><h1>دفتر الديون</h1><span>محمود ناجي</span></div>
    <form class="card" id="auth-form" novalidate>
      <div class="seg" role="group" aria-label="نوع الدخول"><button type="button" data-act="auth-mode" data-v="login" aria-pressed="${!su}">تسجيل الدخول</button><button type="button" data-act="auth-mode" data-v="signup" aria-pressed="${su}">حساب جديد</button></div>
      ${su ? '<div class="field"><label for="a-name">الاسم</label><input class="input" id="a-name" name="name" autocomplete="name"></div>' : ''}
      <div class="field"><label for="a-email">البريد الإلكتروني</label><input class="input" id="a-email" name="username" type="email" dir="ltr" autocomplete="username" inputmode="email" value="${su ? '' : esc(savedEmail())}"></div>
      <div class="field"><label for="a-pass">كلمة المرور</label><input class="input" id="a-pass" name="password" type="password" dir="ltr" autocomplete="${su ? 'new-password' : 'current-password'}"></div>
      <div id="a-warn"></div>
      <button class="btn btn-primary block" id="a-submit" type="submit">${su ? 'إنشاء الحساب' : 'تسجيل الدخول'}</button>
      ${su ? '' : '<button type="button" class="linkbtn" data-act="forgot">نسيت كلمة المرور؟</button>'}
    </form>
    <p class="fineprint">${su ? 'بعد إنشاء حسابك، يقوم المدير بتفعيله وتحديد صلاحياتك.' : 'يكفي تسجيل الدخول مرة واحدة، وبعدها يفتح التطبيق تلقائياً على هذا الهاتف.'}</p>
    ${isStandalone() ? '' : '<button type="button" class="linkbtn" data-act="install">ثبّت التطبيق على الشاشة الرئيسية ليبقى تسجيل الدخول محفوظاً</button>'}
  </section>`;
}
function verifyView(){
  const email = (auth.currentUser || {}).email || '';
  return `<section class="login">${iconImg()}
    <div class="brandname"><h1>تأكيد البريد الإلكتروني</h1><span dir="ltr">${esc(email)}</span></div>
    <div class="card"><p>أرسلنا رابط تأكيد إلى بريدك الإلكتروني. افتح الرسالة واضغط على الرابط، ثم عد إلى هنا واضغط «تم التأكيد». إذا لم تجد الرسالة، تحقق من مجلد الرسائل غير المرغوب فيها (Spam).</p>
      <div id="v-warn"></div>
      <button class="btn btn-primary block" data-act="verify-done">${ic('check')}تم التأكيد</button>
      <button class="btn btn-ghost block" data-act="verify-resend">إعادة إرسال الرابط</button>
      <button class="linkbtn" data-act="logout">تسجيل الخروج</button></div>
  </section>`;
}
function waitingView(){
  const m = st.me || {}, stopped = (m.code || 0) > 0;
  const title = m.removed ? 'تمت إزالة هذا الحساب' : stopped ? 'تم إيقاف حسابك' : 'حسابك بانتظار التفعيل';
  const text = m.removed ? 'أزال صاحب الدفتر هذا الحساب، لذا لا يمكن الدخول إلى التطبيق.' : stopped ? 'أوقف المدير حسابك. يرجى مراجعته لإعادة تفعيله.' : 'يجب أن يفعّل المدير حسابك من صفحة الموظفين، وسيفتح التطبيق هنا تلقائياً بعد التفعيل.';
  return `<section class="login">${iconImg()}
    <div class="brandname"><h1>${title}</h1><span>${esc(m.name || '')}</span></div>
    <div class="card"><p>${text}</p>
      <button class="btn btn-ghost block" data-act="logout">${ic('logout')}تسجيل الخروج</button></div>
  </section>`;
}
function rulesView(){
  return `<section class="login">${iconImg()}
    <div class="brandname"><h1>التطبيق غير جاهز بعد</h1></div>
    <div class="card"><p>لم تُضف قواعد الحماية في Firebase بعد. بعد إضافتها، اضغط «إعادة المحاولة».</p>
      <button class="btn btn-primary block" data-act="reload">إعادة المحاولة</button>
      <button class="linkbtn" data-act="logout">تسجيل الخروج</button></div>
  </section>`;
}
function errorView(){
  return `<section class="login">${iconImg()}
    <div class="brandname"><h1>حدث خطأ</h1></div>
    <div class="card"><p>تأكد من الاتصال بالإنترنت واضغط «إعادة المحاولة».</p>${st.fatal ? `<p class="fineprint" dir="ltr">${esc(st.fatal)}</p>` : ''}
      <button class="btn btn-primary block" data-act="reload">إعادة المحاولة</button>
      <button class="linkbtn" data-act="logout">تسجيل الخروج</button></div>
  </section>`;
}
function authMsg(err){
  const c = (err && err.code) || '';
  if (c.includes('invalid-credential') || c.includes('wrong-password') || c.includes('user-not-found') || c.includes('invalid-login')) return 'البريد الإلكتروني أو كلمة المرور غير صحيحة.';
  if (c.includes('email-already-in-use')) return 'هذا البريد الإلكتروني مسجّل مسبقاً. اضغط «تسجيل الدخول».';
  if (c.includes('weak-password')) return 'يجب أن تتكون كلمة المرور من 6 أحرف أو أكثر.';
  if (c.includes('invalid-email')) return 'صيغة البريد الإلكتروني غير صحيحة.';
  if (c.includes('network-request-failed')) return 'لا يوجد اتصال بالإنترنت. تأكد من الاتصال وحاول مرة أخرى.';
  if (c.includes('too-many-requests')) return 'محاولات كثيرة. انتظر قليلاً ثم حاول مجدداً.';
  return 'تعذّر إتمام العملية. حاول مرة أخرى.';
}

/* ---------- app shell ---------- */
const viewKey = () => ui.view ? `${ui.view.type}:${ui.view.id || ''}` : `tab:${ui.tab}`;
function viewTitle(){
  const v = ui.view;
  if (v.type === 'customer') return (cust(v.id) || {}).name || '';
  const B = bookByView(v.type); if (B) return (party(B, v.id) || {}).name || '';
  return {log: 'سجل الحركات', users: 'الموظفون والصلاحيات', settings: 'إعدادات المحل'}[v.type] || '';
}
function whoChip(u){ return `<button class="who" data-act="account" aria-label="حسابي"><span class="who-av">${esc(initial(u.name))}</span><span class="who-txt"><b>${esc(u.name)}</b><small>${ROLES[u.role]}</small></span></button>`; }
function barView(){
  const u = me();
  if (ui.view) return `<header class="bar"><button class="iconbtn" data-act="back" aria-label="رجوع">${ic('back')}</button><div class="bar-title">${esc(viewTitle())}</div>${whoChip(u)}</header>`;
  return `<header class="bar"><img class="logo" src="icons/wordmark.png" alt="محمود ناجي"><span class="bar-app">دفتر الديون</span><span class="spacer"></span>${whoChip(u)}</header>`;
}
const netHTML = () => st.online ? '' : `<div class="ribbon">${ic('cloud')}<span>لا يوجد اتصال بالإنترنت. ما تسجّله يُحفظ على الهاتف ويُرفع تلقائياً عند عودة الاتصال.</span></div>`;
function renderNet(){ const el = $('#net'); if (el) el.innerHTML = netHTML(); }
function navView(){
  const u = me(), tabs = [['customers', 'الزبائن', 'users']];
  for (const B of BOOKS) if (can.book(B, u)) tabs.push([B.tab, B.t.title, B.icon]);
  tabs.push(u.role === 'owner' ? ['approvals', 'الموافقات', 'inbox'] : ['requests', 'طلباتي', 'inbox']);
  if (can.reports(u)) tabs.push(['reports', 'التقارير', 'chart']);
  if (u.role === 'owner') tabs.push(['more', 'المزيد', 'more']);
  const pc = pendingCount();
  return `<nav class="nav" aria-label="الأقسام"><div class="nav-in">${tabs.map(([k, l, i]) =>
    `<button class="tab" data-act="tab" data-tab="${k}" ${ui.tab === k ? 'aria-current="page"' : ''}>${ic(i)}<span>${l}</span>${k === 'approvals' && pc ? `<span class="badge">${pc}</span>` : ''}</button>`).join('')}</div></nav>`;
}
function screenView(){
  if (ui.view) {
    if (ui.view.type === 'customer') return customerScreen(ui.view.id);
    const B = bookByView(ui.view.type); if (B) return partyScreen(B, ui.view.id);
    if (ui.view.type === 'log') return logScreen();
    if (ui.view.type === 'users') return usersScreen();
    if (ui.view.type === 'settings') return settingsScreen();
  }
  const TB = BOOKS.find(B => B.tab === ui.tab); if (TB) return bookScreen(TB);
  if (ui.tab === 'approvals') return approvalsScreen();
  if (ui.tab === 'requests') return requestsScreen();
  if (ui.tab === 'reports') return reportsScreen();
  if (ui.tab === 'more') return moreScreen();
  return customersScreen();
}
const loadingBox = () => `<div class="empty"><div class="spin" role="status" aria-label="جاري التحميل"></div><span>جاري التحميل…</span></div>`;
function appView(){
  const u = me();
  const allowed = {customers: 1, approvals: u.role === 'owner', requests: u.role !== 'owner', reports: can.reports(u), more: u.role === 'owner'};
  for (const B of BOOKS) allowed[B.tab] = can.book(B, u);
  if (!allowed[ui.tab]) { ui.tab = 'customers'; ui.view = null; }
  if (ui.view && ui.view.type !== 'customer' && !bookByView(ui.view.type) && u.role !== 'owner') ui.view = null;
  if (ui.view && ui.view.type === 'customer' && st.custReady && !cust(ui.view.id)) ui.view = null;
  const VB = ui.view && bookByView(ui.view.type);
  if (VB && (!can.book(VB, u) || (VB.st.ready && !party(VB, ui.view.id)))) ui.view = null;
  const TB = BOOKS.find(B => B.tab === ui.tab);
  const fab = ui.view ? '' : ui.tab === 'customers' ? `<button class="fab" data-act="add-cust">${ic('plus')}زبون جديد</button>`
    : TB && TB.st.ready && !TB.st.blocked ? `<button class="fab" data-act="add-co" data-b="${TB.id}">${ic('plus')}${TB.t.fab}</button>` : '';
  return barView() + `<div id="net">${netHTML()}</div><main class="screen" id="main">${screenView()}</main>` + navView() + fab;
}
function view(){
  switch (st.phase) {
    case 'auth': return authView();
    case 'verify': return verifyView();
    case 'waiting': return waitingView();
    case 'rules': return rulesView();
    case 'error': return errorView();
    case 'app': return appView();
    default: return bootView();
  }
}
function render(){
  const root = $('#app');
  const keep = [];
  root.querySelectorAll('[data-dirty="1"]').forEach(el => { if (el.id) keep.push([el.id, el.value]); });
  const a = document.activeElement;
  const focus = a && root.contains(a) && a.id ? {id: a.id, s: a.selectionStart, e: a.selectionEnd} : null;
  root.className = st.phase === 'app' ? '' : 'is-login';
  root.innerHTML = view();
  for (const [id, v] of keep) { const el = document.getElementById(id); if (el) { el.value = v; el.dataset.dirty = '1'; } }
  if (focus) { const el = document.getElementById(focus.id); if (el) { el.focus({preventScroll: true}); try { if (focus.s != null) el.setSelectionRange(focus.s, focus.e); } catch (err) {} } }
  if (st.phase === 'app') syncView();
}
function go(to){
  ui.scroll[viewKey()] = window.scrollY;
  Object.assign(ui, to);
  render();
  window.scrollTo(0, ui.scroll[viewKey()] || 0);
}

/* ---------- customers ---------- */
const FILTERS = {
  all: {l: 'الكل', test: () => true},
  owed: {l: 'عليهم دين', test: r => r.b.IQD > 0 || r.b.USD > 0},
  late: {l: 'متأخرون', test: r => r.d && r.d.late},
  settled: {l: 'مسدّدون', test: r => r.b.IQD <= 0 && r.b.USD <= 0}
};
const custRows = () => st.customers.map(c => ({c, b: bal(c.id), d: dueInfo(c.id), p: pend(c.id), last: lastAt(c.id)}));
function chipsHTML(){
  const rows = custRows();
  return Object.keys(FILTERS).map(k => `<button class="chip" data-act="filter" data-f="${k}" aria-pressed="${ui.filter === k}">${FILTERS[k].l}<span class="n">${rows.filter(FILTERS[k].test).length}</span></button>`).join('');
}
function custRow(r, showBal){
  const {c, b, d, p} = r, sub = [], pills = [];
  if (c.note) sub.push(`<span>${esc(c.note)}</span>`);
  sub.push(`<span>آخر حركة ${relDay(isoOf(new Date(r.last || Date.now())))}</span>`);
  if (showBal && d) {
    if (d.late) pills.push(`<span class="pill late">${dueText(d)}</span>`);
    else if (d.days <= 5) pills.push(`<span class="pill soon">${dueText(d)}</span>`);
  }
  if (p.n) pills.push(`<span class="pill wait">${p.n === 1 ? 'حركة معلّقة' : countAr(p.n, '', 'حركتان معلّقتان', 'حركات معلّقة', 'حركة معلّقة')}</span>`);
  let right = '';
  if (showBal) {
    const lines = [];
    for (const cur of ['IQD', 'USD']) {
      if (b[cur] > 0) lines.push(amt(b[cur], cur, 'owe'));
      else if (b[cur] < 0) lines.push(`<span class="cred-l">له ${amt(-b[cur], cur, 'cred')}</span>`);
    }
    right = `<span class="bal">${lines.length ? lines.join('') : '<span class="pill ok">مسدد</span>'}</span>`;
  }
  return `<button class="row" data-act="open-cust" data-id="${c.id}"><span class="av">${esc(initial(c.name))}</span>
    <span class="main"><span class="name">${esc(c.name)}</span><span class="sub">${sub.join('<i class="dot"></i>')}</span>${pills.length ? `<span class="pills">${pills.join('')}</span>` : ''}</span>${right}</button>`;
}
function custListHTML(){
  if (!st.custReady) return loadingBox();
  const u = me(), showBal = can.seeBalances(u);
  const q = norm(ui.q), qd = toLatin(ui.q).replace(/\D/g, '');
  let rows = custRows();
  if (q) rows = rows.filter(r => norm(r.c.name).includes(q) || norm(r.c.note).includes(q) || (qd.length >= 3 && toLatin(r.c.phone).replace(/\D/g, '').includes(qd)));
  if (showBal) rows = rows.filter(FILTERS[ui.filter].test);
  if (!rows.length) {
    if (q) return `<div class="empty">${ic('search')}<span>لا يوجد زبون بهذا الاسم.</span><button class="linkbtn" data-act="add-cust" data-name="${esc(ui.q.trim())}">أضف «${esc(ui.q.trim())}» كزبون جديد</button></div>`;
    if (!st.customers.length) return `<div class="empty">${ic('users')}<span>لا يوجد زبائن بعد. اضغط «زبون جديد» لإضافة أول زبون مع رصيده السابق من الدفتر.</span>${u.role === 'owner' ? '<button class="linkbtn" data-act="import">أو استورد أرصدة الدفتر من ملف إكسل</button>' : ''}</div>`;
    return `<div class="empty">${ic('users')}<span>لا يوجد زبائن في هذه القائمة.</span></div>`;
  }
  return `<div class="list">${rows.map(r => custRow(r, showBal)).join('')}</div>`;
}
function customersScreen(){
  const u = me(), showBal = can.seeBalances(u), d = new Date();
  let h = `<div class="titlebar"><h1 class="h1">الزبائن</h1><span class="today">${WEEKDAYS[d.getDay()]} ${fmtDate(todayISO())}</span></div>`;
  if (u.role === 'owner' && pendingCount()) {
    const pc = pendingCount();
    h += `<button class="notice" data-act="tab" data-tab="approvals"><span class="count">${pc}</span><span class="txt"><b>${countAr(pc, 'حركة واحدة', 'حركتان', 'حركات', 'حركة')} بانتظار موافقتك</b><small>سجّلها الموظفون، وتُحتسب بعد موافقتك</small></span>${ic('back', 'flip')}</button>`;
  }
  const abs = u.role === 'owner' ? autoBackupState() : null;
  if (abs && !abs.ok && st.custReady && st.customers.length) {
    h += `<div class="backup">${ic('download')}<span class="txt"><b>توقف النسخ الاحتياطي التلقائي</b><small>${abs.ab ? `آخر نسخة ناجحة ${relDay(isoOf(new Date(abs.ab.at)))}. ` : ''}نزل نسخة إكسل الآن واحفظها.</small></span><button class="btn btn-ghost" data-act="export">تنزيل الآن</button></div>`;
  } else if (!abs && u.role === 'owner' && st.custReady && st.customers.length && Date.now() - (st.shop.lastBackupAt || 0) > 7 * 864e5) {
    h += `<div class="backup">${ic('download')}<span class="txt"><b>${st.shop.lastBackupAt ? `آخر نسخة احتياطية ${relDay(isoOf(new Date(st.shop.lastBackupAt)))}` : 'لم تنزّل نسخة احتياطية بعد'}</b><small>نزّل نسخة إكسل واحفظها في بريدك الإلكتروني. تستغرق ثوانٍ.</small></span><button class="btn btn-ghost" data-act="export">تنزيل الآن</button></div>`;
  }
  if (can.seeTotals(u) && st.custReady) {
    const t = totals();
    h += `<section class="totals" aria-label="المطلوب من الزبائن">
      <div class="total"><span class="lbl">المطلوب بالدينار</span><span class="val${fitCls(fmtNum(t.IQD, 'IQD'))}">${fmtNum(t.IQD, 'IQD')}<small>د.ع</small></span></div>
      <div class="total"><span class="lbl">المطلوب بالدولار</span><span class="val${fitCls(fmtNum(t.USD, 'USD'))}">${fmtNum(t.USD, 'USD')}<small>$</small></span></div></section>
      <div class="meta-line"><span>${t.owed ? countAr(t.owed, 'زبون واحد عليه دين', 'زبونان عليهما دين', 'زبائن عليهم دين', 'زبوناً عليهم دين') : 'لا توجد ديون مفتوحة'}</span>${t.late ? `<span class="late-txt">${countAr(t.late, 'زبون واحد متأخر', 'زبونان متأخران', 'زبائن متأخرين', 'زبوناً متأخراً')}</span>` : ''}</div>`;
  }
  if (showBal && st.custReady && can.message(u) && totals().owed) h += `<button class="btn btn-ghost block" data-act="bulk">${ic('wa')}إرسال كشف الحساب للجميع</button>`;
  h += `<label class="search" for="q">${ic('search')}<input id="q" type="search" placeholder="ابحث بالاسم أو المنطقة أو الرقم" value="${esc(ui.q)}" autocomplete="off" enterkeyhint="search"></label>`;
  if (showBal) h += `<div class="chips" id="cust-chips" role="group" aria-label="تصفية">${chipsHTML()}</div>`;
  return h + `<div id="cust-list">${custListHTML()}</div>`;
}

/* ---------- one customer ---------- */
function entRow(e, runAfter, showCust){
  const d = parseISO(e.date), inv = isInvoice(e);
  const cls = e.status === 'pending' ? ' is-wait' : e.status === 'rejected' ? ' is-rej' : '';
  let stamp = '';
  if (e.status === 'pending') stamp = '<span class="stamp wait">بانتظار الموافقة</span>';
  else if (e.status === 'rejected') stamp = '<span class="stamp rej">مرفوضة</span>';
  else if (e.status === 'approved' && e.by !== e.approvedBy) stamp = `<span class="stamp ok">وافق عليها ${esc(uname(e.approvedBy))}</span>`;
  const meta = [`<span class="no" dir="ltr">${noTag(e.no)}</span>`, `<span>سجّلها ${esc(uname(e.by))}</span>`];
  if (e.invNo) meta.push(`<span>قائمة رقم <span dir="auto">${esc(e.invNo)}</span></span>`);
  if (inv && e.due && e.status !== 'rejected') meta.push(`<span>الموعد ${fmtDate(e.due)}</span>`);
  if (e.edits && e.edits.length) meta.push('<span>معدّلة</span>');
  const tl = `<span class="tl ${inv ? 'debt' : 'pay'}">${entryLabel(e)}</span>`;
  const what = showCust ? `${tl}<span class="cname">${esc(partyName(e))}</span>` : `${tl}${e.note ? `<span class="note">${esc(e.note)}</span>` : ''}`;
  let run = '';
  if (runAfter && runAfter.has(e.id)) {
    const v = runAfter.get(e.id);
    const B = bookOf(e);
    run = `<span class="run">${B ? bRunText(B, v, e.cur) : v < 0 ? `له ${amtText(-v, e.cur)}` : `الرصيد ${amtText(v, e.cur)}`}</span>`;
  }
  return `<button class="ent${cls}" data-act="open-entry" data-id="${e.id}">
    <span class="date"><b>${d.getDate()}</b><small>${MONTHS_SHORT[d.getMonth()]}</small></span>
    <span class="body"><span class="what">${what}</span>${showCust && e.note ? `<span class="meta">${esc(e.note)}</span>` : ''}<span class="meta">${meta.join('<i class="dot"></i>')}</span>${stamp ? `<span class="stamps">${stamp}</span>` : ''}${e.status === 'rejected' && e.reason ? `<span class="reason">${esc(e.reason)}</span>` : ''}</span>
    <span class="fig">${amt(e.amount, e.cur, inv ? 'owe' : 'cred')}${run}</span></button>`;
}
function ledgerHTML(list, runAfter, showCust){
  let h = '', lastM = '';
  for (const e of list) {
    const d = parseISO(e.date), m = `${d.getFullYear()}-${d.getMonth()}`;
    if (m !== lastM) { h += `<div class="month-h">${MONTHS[d.getMonth()]} ${d.getFullYear()}</div>`; lastM = m; }
    h += entRow(e, runAfter, showCust);
  }
  return `<div class="ledger">${h}</div>`;
}
function customerScreen(cid){
  const c = cust(cid);
  if (!c) return loadingBox();
  if (c.archived) return `<div class="empty">${ic('trash')}<span>${ACCOUNT.cust.t.gone}</span><button class="btn btn-ghost" data-act="back">رجوع</button></div>`;
  const u = me(), list = custList(cid);
  const b = bal(cid), d = dueInfo(cid), p = list ? pend(cid, list) : pend(cid);
  let h = `<section class="cust-head${headCls(c.name)}"><span class="av lg">${esc(initial(c.name))}</span><div class="info"><h1 class="h1">${esc(c.name)}</h1>${c.note ? `<span class="sub">${esc(c.note)}</span>` : ''}</div>${can.editCustomer(u) ? `<button class="mini" data-act="edit-cust" data-id="${c.id}">${ic('edit')}تعديل</button>` : ''}${can.removeAccount(u) ? `<button class="iconbtn danger" data-act="rm-cust" aria-label="حذف الزبون">${ic('trash')}</button>` : ''}</section>`;
  if (c.phone) h += `<div class="phone-row"><span class="phone" dir="ltr">${esc(c.phone)}</span><a class="mini" href="tel:${esc(toLatin(c.phone).replace(/[^\d+]/g, ''))}">${ic('phone')}اتصال</a><button class="mini" data-act="copy" data-text="${esc(c.phone)}">${ic('copy')}نسخ</button></div>`;
  const lines = [];
  for (const cur of ['IQD', 'USD']) {
    if (b[cur] > 0) lines.push(amt(b[cur], cur, 'owe'));
    else if (b[cur] < 0) lines.push(`<span class="cred-l" style="font-size:16px">له ${amt(-b[cur], cur, 'cred')}</span>`);
  }
  const owes = b.IQD > 0 || b.USD > 0;
  let foot = '';
  if (d) foot += `<div class="pills" style="align-items:center"><span class="pill ${d.late ? 'late' : d.days <= 5 ? 'soon' : 'off'}">${dueText(d)}</span><span>موعد التسديد ${fmtDate(d.due)}</span></div>`;
  if (p.n) {
    const parts = [];
    for (const cur of ['IQD', 'USD']) { if (p.debt[cur]) parts.push(`دين ${amtText(p.debt[cur], cur)}`); if (p.pay[cur]) parts.push(`تسديد ${amtText(p.pay[cur], cur)}`); }
    foot += `<div>${ic('clock')} بانتظار الموافقة: ${parts.join('، ')}</div>`;
  }
  for (const cur of ['IQD', 'USD']) {
    const lim = cur === 'IQD' ? c.limitIQD : c.limitUSD;
    if (!lim) continue;
    const used = Math.max(0, b[cur]), pct = Math.round(used / lim * 100);
    foot += `<div><div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:6px"><span>سقف الدين ${amtText(lim, cur)}</span><span>نسبة الاستخدام ${pct}%</span></div><div class="meter${pct > 100 ? ' over' : ''}"><i style="width:${Math.min(100, pct)}%"></i></div></div>`;
  }
  // the correction works from the statement itself, so it waits until the entries have loaded
  const adj = can.adjust(u) ? `<button class="mini" data-act="adjust" ${list ? '' : 'disabled'}>${ic('edit')}تعديل الرصيد</button>` : '';
  h += `<section class="balance" aria-label="رصيد الزبون"><div class="bal-top"><span class="k">${owes ? 'المبلغ المستحق عليه' : lines.length ? 'له رصيد لدينا' : 'الحساب'}</span>${adj}</div>
    <div class="bal-lines">${lines.length ? lines.join('') : '<span class="settled">مسدد بالكامل</span>'}</div>${foot ? `<div class="bal-foot">${foot}</div>` : ''}</section>`;
  h += `<div class="actions"><button class="btn btn-debt grow" data-act="new-entry" data-type="debt">${ic('plus')}دين جديد</button><button class="btn btn-pay grow" data-act="new-entry" data-type="pay">${ic('check')}تسديد</button></div>`;
  if (can.message(u)) h += `<div class="actions"><button class="btn btn-ghost grow" data-act="remind" ${owes ? '' : 'disabled'}>${ic('bell')}تذكير</button><button class="btn btn-ghost grow" data-act="send-statement" ${list ? '' : 'disabled'}>${ic('doc')}إرسال كشف الحساب</button></div>`;
  if (!list) return h + `<section class="stack"><div class="sec-h"><h2>كشف الحساب</h2></div>${loadingBox()}</section>`;
  const all = list.filter(e => e.status !== 'deleted');
  const runAfter = new Map(), run = {IQD: 0, USD: 0};
  for (const e of all.filter(x => x.status === 'approved').sort(sortChrono)) { run[e.cur] = r2(run[e.cur] + effect(e)); runAfter.set(e.id, run[e.cur]); }
  const sorted = all.slice().sort((a, b2) => -sortChrono(a, b2));
  h += `<section class="stack"><div class="sec-h"><h2>كشف الحساب</h2><span>${sorted.length ? countAr(sorted.length, 'حركة واحدة', 'حركتان', 'حركات', 'حركة') : ''}</span></div>
    ${sorted.length ? ledgerHTML(sorted, runAfter, false) : `<div class="empty">${ic('doc')}<span>لا توجد حركات بعد. سجّل أول دين أو تسديد من الأزرار أعلاه.</span></div>`}</section>`;
  return h;
}

/* ---------- the two-way books: companies, private debts ---------- */
const bRows = B => B.st.list.map(c => ({c, b: bBal(B, c.id), d: bDueInfo(B, c.id), p: bPendList(B, c.id).length, last: bLastAt(B, c.id)}));
// «سدادنا / سدادي»: when we pay them; «سدادهم / تحصيلي»: when they pay us
function bDueText(B, x, ours){ const w = ours ? B.t.dueOut : B.t.dueIn; return x.late ? `${w} متأخر ${daysAr(-x.days)}` : x.days === 0 ? `${w} اليوم` : `${w} بعد ${daysAr(x.days)}`; }
function bDuePills(B, d){
  const out = [];
  for (const [x, ours] of [[d.out, true], [d.in, false]]) if (x && (x.late || x.days <= 5)) out.push(`<span class="pill ${x.late ? 'late' : 'soon'}">${bDueText(B, x, ours)}</span>`);
  return out;
}
function bBalLines(B, b){
  const lines = [];
  for (const cur of ['IQD', 'USD']) {
    if (b[cur] > 0) lines.push(`<span class="dline"><small class="dlbl">${B.t.in}</small>${amt(b[cur], cur, 'owe')}</span>`);
    else if (b[cur] < 0) lines.push(`<span class="dline"><small class="dlbl">${B.t.out}</small>${amt(-b[cur], cur, 'cred')}</span>`);
  }
  return lines;
}
function bChipsHTML(B){
  const rows = bRows(B);
  return Object.keys(B.filters).map(k => `<button class="chip" data-act="co-filter" data-b="${B.id}" data-f="${k}" aria-pressed="${B.ui.filter === k}">${B.filters[k].l}<span class="n">${rows.filter(B.filters[k].test).length}</span></button>`).join('');
}
function bRow(B, r){
  const {c, b, d, p} = r, sub = [], pills = bDuePills(B, d);
  if (c.note) sub.push(`<span>${esc(c.note)}</span>`);
  sub.push(`<span>آخر حركة ${relDay(isoOf(new Date(r.last || Date.now())))}</span>`);
  if (p) pills.push(`<span class="pill wait">${p === 1 ? 'حركة معلّقة' : countAr(p, '', 'حركتان معلّقتان', 'حركات معلّقة', 'حركة معلّقة')}</span>`);
  const lines = bBalLines(B, b);
  return `<button class="row" data-act="open-co" data-b="${B.id}" data-id="${c.id}"><span class="av">${esc(initial(c.name))}</span>
    <span class="main"><span class="name">${esc(c.name)}</span><span class="sub">${sub.join('<i class="dot"></i>')}</span>${pills.length ? `<span class="pills">${pills.join('')}</span>` : ''}</span>
    <span class="bal">${lines.length ? lines.join('') : '<span class="pill ok">مسدّد</span>'}</span></button>`;
}
const rulesBox = B => `<div class="empty">${ic('shield')}<span>${me().role === 'owner' ? B.t.rulesOwner : B.t.rulesStaff}</span><button class="btn btn-ghost" data-act="reload">إعادة المحاولة</button></div>`;
function bListHTML(B){
  if (B.st.blocked) return rulesBox(B);
  if (!B.st.ready) return loadingBox();
  const q = norm(B.ui.q), qd = toLatin(B.ui.q).replace(/\D/g, '');
  let rows = bRows(B);
  if (q) rows = rows.filter(r => norm(r.c.name).includes(q) || norm(r.c.note).includes(q) || (qd.length >= 3 && toLatin(r.c.phone).replace(/\D/g, '').includes(qd)));
  rows = rows.filter(B.filters[B.ui.filter].test);
  if (!rows.length) {
    if (q) return `<div class="empty">${ic('search')}<span>${B.t.noMatch}</span><button class="linkbtn" data-act="add-co" data-b="${B.id}" data-name="${esc(B.ui.q.trim())}">أضف «${esc(B.ui.q.trim())}» ${B.t.addAs}</button></div>`;
    if (!B.st.list.length) return `<div class="empty">${ic(B.icon)}<span>${B.t.none}</span></div>`;
    return `<div class="empty">${ic(B.icon)}<span>${B.t.noneHere}</span></div>`;
  }
  return `<div class="list">${rows.map(r => bRow(B, r)).join('')}</div>`;
}
// a total's size by its length, so a figure is never cut: 18,645,000 fits a small phone's half width only smaller
const headCls = name => String(name || '').length > 30 ? ' long xl' : String(name || '').length > 16 ? ' long' : '';
const fitCls = txt => txt.length > 12 ? ' xs' : txt.length > 9 ? ' sm' : '';
function totLines(sum, cls){
  const parts = [];
  if (sum.IQD || !sum.USD) parts.push(`<span class="val ${cls}${fitCls(fmtNum(sum.IQD, 'IQD'))}">${fmtNum(sum.IQD, 'IQD')}<small>د.ع</small></span>`);
  if (sum.USD) parts.push(`<span class="val ${cls}${fitCls(fmtNum(sum.USD, 'USD'))}">${fmtNum(sum.USD, 'USD')}<small>$</small></span>`);
  return parts.join('');
}
function bookScreen(B){
  const u = me(), d = new Date();
  let h = `<div class="titlebar"><h1 class="h1">${B.t.title}</h1><span class="today">${WEEKDAYS[d.getDay()]} ${fmtDate(todayISO())}</span></div>`;
  if (B.st.blocked) return h + rulesBox(B);
  if (can.seeTotals(u) && B.st.ready) {
    const t = bTotals(B);
    h += `<section class="totals" aria-label="${B.t.totals}">
      <div class="total"><span class="lbl">${B.t.totIn}</span>${totLines(t.in, 'owe')}</div>
      <div class="total"><span class="lbl">${B.t.totOut}</span>${totLines(t.out, 'cred')}</div></section>`;
  }
  h += `<label class="search" for="${B.id}-q">${ic('search')}<input id="${B.id}-q" type="search" placeholder="ابحث بالاسم أو الرقم" value="${esc(B.ui.q)}" autocomplete="off" enterkeyhint="search"></label>`;
  h += `<div class="chips" id="${B.id}-chips" role="group" aria-label="تصفية">${bChipsHTML(B)}</div>`;
  return h + `<div id="${B.id}-list">${bListHTML(B)}</div>`;
}
function partyScreen(B, id){
  if (B.st.blocked) return rulesBox(B);
  const c = party(B, id);
  if (!c) return loadingBox();
  if (c.archived) return `<div class="empty">${ic('trash')}<span>${B.t.rm.gone}</span><button class="btn btn-ghost" data-act="back">رجوع</button></div>`;
  const u = me(), list = bList(B, id), b = bBal(B, id), d = bDueInfo(B, id);
  let h = `<section class="cust-head${headCls(c.name)}"><span class="av lg">${esc(initial(c.name))}</span><div class="info"><h1 class="h1">${esc(c.name)}</h1>${c.note ? `<span class="sub">${esc(c.note)}</span>` : ''}</div>${can.editParty(B, u) ? `<button class="mini" data-act="edit-co" data-b="${B.id}" data-id="${c.id}">${ic('edit')}تعديل</button>` : ''}${can.removeAccount(u) ? `<button class="iconbtn danger" data-act="rm-cust" data-a="${B.id}" aria-label="${B.t.rm.btn}">${ic('trash')}</button>` : ''}</section>`;
  if (c.phone) h += `<div class="phone-row"><span class="phone" dir="ltr">${esc(c.phone)}</span><a class="mini" href="tel:${esc(toLatin(c.phone).replace(/[^\d+]/g, ''))}">${ic('phone')}اتصال</a><button class="mini" data-act="copy" data-text="${esc(c.phone)}">${ic('copy')}نسخ</button></div>`;
  const lines = bBalLines(B, b);
  let foot = '';
  for (const [x, ours] of [[d.out, true], [d.in, false]]) if (x) foot += `<div class="pills" style="align-items:center"><span class="pill ${x.late ? 'late' : x.days <= 5 ? 'soon' : 'off'}">${bDueText(B, x, ours)}</span><span>الموعد ${fmtDate(x.due)}</span></div>`;
  const pl = bPendList(B, id, list);
  if (pl.length) foot += `<div>${ic('clock')} بانتظار الموافقة: ${pl.map(e => `${entryLabel(e)} ${amtText(e.amount, e.cur)}`).join('، ')}</div>`;
  h += `<section class="balance" aria-label="${B.t.account}"><span class="k">الحساب</span>
    <div class="bal-lines">${lines.length ? lines.join('') : '<span class="settled">الحساب مسدّد بالكامل</span>'}</div>${foot ? `<div class="bal-foot">${foot}</div>` : ''}</section>`;
  h += `<div class="actions quad">${B.order.map(k =>
    `<button class="btn ${B.types[k].inv ? 'btn-debt' : 'btn-pay'}" data-act="new-co-entry" data-type="${k}">${ic(B.types[k].inv ? 'plus' : 'check')}${B.types[k].l}</button>`).join('')}</div>`;
  if (can.message(u)) h += `<div class="actions"><button class="btn btn-ghost grow" data-act="send-statement" data-b="${B.id}" ${list ? '' : 'disabled'}>${ic('doc')}إرسال كشف الحساب</button></div>`;
  if (!list) return h + `<section class="stack"><div class="sec-h"><h2>كشف الحساب</h2></div>${loadingBox()}</section>`;
  const all = list.filter(e => e.status !== 'deleted');
  const runAfter = new Map(), run = {IQD: 0, USD: 0};
  for (const e of all.filter(x => x.status === 'approved').sort(sortChrono)) { run[e.cur] = r2(run[e.cur] + bEffect(e)); runAfter.set(e.id, run[e.cur]); }
  const sorted = all.slice().sort((a, b2) => -sortChrono(a, b2));
  h += `<section class="stack"><div class="sec-h"><h2>كشف الحساب</h2><span>${sorted.length ? countAr(sorted.length, 'حركة واحدة', 'حركتان', 'حركات', 'حركة') : ''}</span></div>
    ${sorted.length ? ledgerHTML(sorted, runAfter, false) : `<div class="empty">${ic('doc')}<span>${B.t.firstEntry}</span></div>`}</section>`;
  return h;
}

/* ---------- approvals, requests ---------- */
const pendingCount = () => BOOKS.reduce((n, B) => n + B.st.pending.length, st.pending.length);
function approvalsScreen(){
  // oldest first: approving from the top follows the order things happened, so each WhatsApp message carries the
  // balance as it really was (a payment approved before an earlier debt would leave that debt out of its «المتبقي»)
  const list = BOOKS.reduce((L, B) => L.concat(B.st.pending), st.pending.slice()).sort((a, b) => a.at - b.at), seen = new Set();
  let h = `<div class="titlebar"><h1 class="h1">بانتظار موافقتك</h1></div><p class="lead">هذه الحركات سجّلها الموظفون، مرتبة من الأقدم. وافق عليها من الأعلى إلى الأسفل: تُحتسب الحركة فور موافقتك، وتظهر لك رسالة الواتساب الخاصة بحركة الزبون جاهزة للإرسال.</p>`;
  if (!list.length) return h + `<div class="empty">${ic('check')}<span>لا توجد حركات بانتظار موافقتك.</span></div>`;
  return h + '<div class="stack">' + list.map(e => {
    const B = bookOf(e), inv = isInvoice(e), gone = accountGone(e), lc = !B && !gone && e.type === 'debt' ? limitCheck(e.cid, e.cur, e.amount, e.id) : null;
    const pk = B ? `${B.id}:${e[B.key]}` : `c:${e.cid}`, older = seen.has(pk); seen.add(pk);
    const meta = [`<span>سجّلها ${esc(uname(e.by))}</span>`, `<span>${fmtStamp(e.at)}</span>`];
    if (B) meta.unshift(`<span>${B.t.kind}</span>`);
    if (e.invNo) meta.push(`<span>قائمة رقم <span dir="auto">${esc(e.invNo)}</span></span>`);
    if (e.due) meta.push(`<span>الموعد ${fmtDate(e.due)}</span>`);
    return `<article class="appr"><button class="appr-main" data-act="open-entry" data-id="${e.id}">
        <span class="appr-top"><span class="cname">${esc(partyName(e))}</span><span class="tl ${inv ? 'debt' : 'pay'}">${B ? entryLabel(e) : e.type === 'debt' ? 'دين جديد' : 'تسديد'}</span></span>
        <span class="appr-amt">${amt(e.amount, e.cur, inv ? 'owe' : 'cred')}</span>
        ${e.note ? `<span>${esc(e.note)}</span>` : ''}
        <span class="meta">${meta.join('<i class="dot"></i>')}</span>
        ${lc ? `<span class="warnbox">${ic('alert')}<span>يتجاوز سقف الزبون بمقدار ${amtText(lc.over, lc.cur)}. يصبح الرصيد ${amtText(lc.projected, lc.cur)} والسقف ${amtText(lc.lim, lc.cur)}.</span></span>` : ''}
        ${older ? `<span class="warnbox soft">${ic('info')}<span>توجد أعلاها حركة أقدم ${B ? B.t.same : 'للزبون نفسه'} بانتظار الموافقة. وافق عليها أولاً ليظهر الرصيد صحيحاً.</span></span>` : ''}
        ${gone ? `<span class="warnbox">${ic('alert')}<span>${accountOf(e).t.late}</span></span>` : ''}
      </button>
      <div class="appr-actions">${gone ? '' : `<button class="btn btn-primary grow" data-act="approve" data-id="${e.id}">${ic('check')}قبول</button>`}<button class="btn btn-ghost danger grow" data-act="reject" data-id="${e.id}">${ic('x')}رفض</button></div></article>`;
  }).join('') + '</div>';
}
function requestsScreen(){
  const waiting = BOOKS.reduce((L, B) => L.concat(B.st.myPending), st.myPending.slice()), rejected = BOOKS.reduce((L, B) => L.concat(B.st.myRejected), st.myRejected.slice());
  const list = waiting.concat(rejected);
  let h = `<div class="titlebar"><h1 class="h1">طلباتي</h1></div><p class="lead">تُرسل كل حركة تسجّلها إلى ${esc(ownerName())}. هنا ترى ما ينتظر الموافقة، وما رُفض وسبب رفضه. الحركات المقبولة تجدها في كشف الحساب.</p>`;
  if (list.length) h += `<div class="meta-line" style="margin-top:0"><span>${waiting.length ? countAr(waiting.length, 'حركة واحدة تنتظر', 'حركتان تنتظران', 'حركات تنتظر', 'حركة تنتظر') : 'لا توجد حركات تنتظر'}</span>${rejected.length ? `<span class="late-txt">${countAr(rejected.length, 'حركة واحدة مرفوضة', 'حركتان مرفوضتان', 'حركات مرفوضة', 'حركة مرفوضة')}</span>` : ''}</div>`;
  if (!list.length) return h + `<div class="empty">${ic('inbox')}<span>لا توجد حركات بانتظار الموافقة. افتح صفحة أي زبون لتسجيل دين أو تسديد.</span></div>`;
  return h + ledgerHTML(list.slice().sort((a, b) => -sortChrono(a, b)), null, true);
}

/* ---------- reports ---------- */
function amtsInline(sum){ const parts = []; for (const cur of ['IQD', 'USD']) if (sum[cur]) parts.push(amt(sum[cur], cur)); return parts.length ? parts.join('') : '<span>—</span>'; }
function cashBlock(sum){ const parts = []; for (const cur of ['IQD', 'USD']) if (sum[cur]) parts.push(`<span>${fmtNum(sum[cur], cur)}<span class="cur">${CUR[cur]}</span></span>`); return parts.length ? parts.join('') : '<span>0<span class="cur">د.ع</span></span>'; }
function reportsScreen(){
  const aging = can.aging(me());
  if (ui.reportTab === 'aging' && !aging) ui.reportTab = 'today';
  let h = `<div class="titlebar"><h1 class="h1">التقارير</h1></div>
    <div class="seg" role="group" aria-label="نوع التقرير"><button data-act="rtab" data-v="today" aria-pressed="${ui.reportTab === 'today'}">جرد اليوم</button><button data-act="rtab" data-v="month" aria-pressed="${ui.reportTab === 'month'}">الشهر</button>${aging ? `<button data-act="rtab" data-v="aging" aria-pressed="${ui.reportTab === 'aging'}">أعمار الديون</button>` : ''}</div>`;
  h += ui.reportTab === 'today' ? todayReport() : ui.reportTab === 'aging' ? agingReport() : monthReport();
  if (can.exportAll(me())) h += `<section class="stack"><button class="btn btn-ghost block" data-act="export">${ic('download')}تنزيل نسخة إكسل</button><p class="note">${ic('info')}<span>ملف واحد يضم أرصدة جميع الزبائن وكل الحركات، يمكنك حفظه كنسخة احتياطية أو تسليمه للمحاسب.</span></p></section>`;
  return h;
}
function todayReport(){
  if (!st.today) return loadingBox();
  // opening balances carried over from the paper book, and the owner's balance corrections, are not today's business
  const t = todayISO(), todays = st.today.filter(e => isoOf(new Date(e.at)) === t && (e.status === 'approved' || e.status === 'pending') && !e.opening && !e.adjust);
  const cash = {IQD: 0, USD: 0}, cashWait = {IQD: 0, USD: 0};
  for (const e of todays) if (e.type === 'pay') { cash[e.cur] = r2(cash[e.cur] + e.amount); if (e.status === 'pending') cashWait[e.cur] = r2(cashWait[e.cur] + e.amount); }
  const waitTxt = (cashWait.IQD || cashWait.USD) ? `منها تنتظر الموافقة: ${[cashWait.IQD ? amtText(cashWait.IQD, 'IQD') : '', cashWait.USD ? amtText(cashWait.USD, 'USD') : ''].filter(Boolean).join(' و ')}` : 'جميعها مقبولة';
  let h = `<section class="cash"><span class="k">النقد المستلم اليوم</span><div class="v">${cashBlock(cash)}</div><span class="s">${waitTxt}</span></section>`;
  h += `<div class="sec-h"><h2>ملخص كل موظف</h2><span>${WEEKDAYS[new Date().getDay()]} ${fmtDate(t)}</span></div><div class="stack">`;
  for (const u of st.users.filter(x => x.active)) {
    const mine = todays.filter(e => e.by === u.id), pay = {IQD: 0, USD: 0}, payWait = {IQD: 0, USD: 0}, debt = {IQD: 0, USD: 0};
    let debtN = 0;
    for (const e of mine) {
      if (e.type === 'pay') { pay[e.cur] = r2(pay[e.cur] + e.amount); if (e.status === 'pending') payWait[e.cur] = r2(payWait[e.cur] + e.amount); }
      else { debt[e.cur] = r2(debt[e.cur] + e.amount); debtN++; }
    }
    h += `<article class="person"><header><span class="av">${esc(initial(u.name))}</span><b>${esc(u.name)}</b><span class="role ${u.role}">${ROLES[u.role]}</span></header>
      <div class="kv"><span>النقد المستلم</span><span class="vals">${amtsInline(pay)}</span></div>
      ${(payWait.IQD || payWait.USD) ? `<div class="kv"><span>منها تنتظر الموافقة</span><span class="vals">${amtsInline(payWait)}</span></div>` : ''}
      <div class="kv"><span>الديون المسجّلة</span><span class="vals">${debtN ? `<span>${countAr(debtN, 'حركة واحدة', 'حركتان', 'حركات', 'حركة')}</span>${amtsInline(debt)}` : '<span>—</span>'}</span></div></article>`;
  }
  return h + '</div>';
}
/* ---------- the age of open debts ----------
   Each customer is aged by his last debt: the day the last one was written down for him, the paper book's balance
   included (the owner's rule). His whole open balance falls in that age's group, the oldest group first, and every
   list starts with the customers past their due date, the latest first, then the rest from the oldest last debt.
   Payments settle the oldest debts first, as summarize() reckons the due date, so what is past due, not yet due or
   without a due date is counted debt by debt. Only customers' approved entries count. The texts here carry no
   diacritics, as the owner asked for everything written from now on. */
const noMarks = s => String(s).replace(/[ً-ْ]/g, '');
const AGES = [
  {k: 'a3', l: 'أكثر من 3 أشهر', min: 91, bar: 'over'},
  {k: 'a2', l: 'من شهرين إلى 3 أشهر', chip: 'شهرين إلى 3 أشهر', min: 61, bar: 'warn'},
  {k: 'a1', l: 'من شهر إلى شهرين', chip: 'شهر إلى شهرين', min: 31, bar: ''},
  {k: 'a0', l: 'أقل من شهر', min: 0, bar: ''}
];
const ageBucket = days => AGES.find(a => days >= a.min).k;
function openPieces(list){
  const approved = list.filter(e => e.status === 'approved').sort(sortChrono), out = [];
  for (const cur of ['IQD', 'USD']) {
    const L = approved.filter(e => e.cur === cur);
    let paid = r2(L.filter(e => e.type === 'pay').reduce((s, e) => s + e.amount, 0));
    for (const e of L) {
      if (e.type !== 'debt') continue;
      if (paid >= e.amount) { paid = r2(paid - e.amount); continue; }
      out.push({cur, amount: r2(e.amount - paid), date: e.date, due: e.due || null});
      paid = 0;
    }
  }
  return out;
}
const zeroSum = () => ({IQD: 0, USD: 0});
const addPiece = (s, p) => { s[p.cur] = r2(s[p.cur] + p.amount); };
function agingRows(){
  const t = todayISO(), byCid = {}, rows = [];
  for (const e of st.aging) if (e.cid) (byCid[e.cid] = byCid[e.cid] || []).push(e);
  for (const c of st.customers) {
    const L = byCid[c.id]; if (!L) continue;
    const pieces = openPieces(L); if (!pieces.length) continue;
    for (const p of pieces) p.late = p.due && p.due < t ? daysBetween(p.due, t) : 0;
    // a balance correction is not a debt; a customer owing only through one is aged by the debts still open
    const debts = L.filter(e => e.type === 'debt' && !e.adjust).map(e => e.date).sort();
    const lastDebt = debts.length ? debts[debts.length - 1] : pieces.reduce((d, p) => p.date > d ? p.date : d, '');
    const age = Math.max(0, daysBetween(lastDebt, t));
    const pays = L.filter(e => e.type === 'pay' && !e.opening && !e.adjust).map(e => e.date).sort();
    const sum = zeroSum(); for (const p of pieces) addPiece(sum, p);
    rows.push({c, pieces, sum, lastDebt, age, bucket: ageBucket(age), late: Math.max(0, ...pieces.map(p => p.late)), lastPay: pays.length ? pays[pays.length - 1] : null});
  }
  return rows;
}
const atPeople = n => n ? `عند ${countAr(n, 'زبون واحد', 'زبونين', 'زبائن', 'زبونا')}` : 'لا يوجد';
// dinars first, then dollars: the order of the list, never a sum of the two
const bySum = (a, b) => (b.IQD - a.IQD) || (b.USD - a.USD);
// past their due date first, the latest first; then the oldest last debt; then the bigger balance
const lateThenOld = (a, b) => ((b.late > 0) - (a.late > 0)) || (b.late - a.late) || (a.lastDebt < b.lastDebt ? -1 : a.lastDebt > b.lastDebt ? 1 : 0) || bySum(a.sum, b.sum);
function agingReport(){
  if (!st.aging) return loadingBox();
  const rows = agingRows();
  if (!rows.length) return `<div class="empty">${ic('check')}<span>لا توجد ديون مفتوحة.</span></div>`;
  const tot = zeroSum(), late = zeroSum(), soon = zeroSum(), none = zeroSum(), nLate = new Set(), nSoon = new Set(), nNone = new Set();
  const by = Object.fromEntries(AGES.map(a => [a.k, {sum: zeroSum(), n: 0}]));
  for (const r of rows) {
    by[r.bucket].n++;
    for (const p of r.pieces) {
      addPiece(tot, p); addPiece(by[r.bucket].sum, p);
      if (!p.due) { addPiece(none, p); nNone.add(r.c.id); } else if (p.late) { addPiece(late, p); nLate.add(r.c.id); } else { addPiece(soon, p); nSoon.add(r.c.id); }
    }
  }
  const stat = (k, sum, n, cls) => `<div class="stat"><span class="k">${k}</span><span class="v${cls ? ' ' + cls : ''}">${amtsInline(sum)}</span><span class="s">${atPeople(n)}</span></div>`;
  let h = `<p class="lead">يصنف كل زبون حسب تاريخ آخر دين سجل عليه، وتبدأ القوائم بالمتأخرين عن موعد التسديد ثم بالأقدم.</p>
    <div class="stat-grid">${stat('متأخرة عن موعدها', late, nLate.size, 'owe')}${stat('لم يحن موعدها', soon, nSoon.size)}${stat('بدون موعد تسديد', none, nNone.size)}${stat('مجموع الديون المفتوحة', tot, rows.length)}</div>`;
  const base = tot.IQD ? 'IQD' : 'USD';
  h += `<section class="stack"><div class="sec-h"><h2>أعمار الديون</h2><span>حسب آخر دين</span></div><div class="list">${AGES.map(a => {
    const x = by[a.k], pct = tot[base] ? Math.round(x.sum[base] / tot[base] * 100) : 0;
    return `<button class="age-row" data-act="aging-f" data-f="${a.k}" data-go="1" aria-pressed="${ui.agingF === a.k}">
      <span class="age-top"><b>${a.l}</b><span class="age-amt">${amtsInline(x.sum)}</span></span>
      <span class="meter${a.bar ? ' ' + a.bar : ''}"><i style="width:${pct}%"></i></span>
      <span class="age-sub"><span>${x.n ? countAr(x.n, 'زبون واحد', 'زبونان', 'زبائن', 'زبونا') : 'لا يوجد'}</span><span>${pct}%</span></span></button>`;
  }).join('')}</div></section>`;
  if (ui.agingF !== 'all' && ui.agingF !== 'late' && !by[ui.agingF]) ui.agingF = 'all';
  const F = ui.agingF;
  const chips = [['all', 'الكل', rows.length], ['late', 'متأخرون', nLate.size], ...AGES.map(a => [a.k, a.chip || a.l, by[a.k].n])];
  let list;
  if (F === 'late') {
    // what is past due, the latest first
    list = rows.filter(r => r.late > 0).map(r => { const sum = zeroSum(); for (const p of r.pieces) if (p.late) addPiece(sum, p); return Object.assign({}, r, {sum}); });
    list.sort((a, b) => (b.late - a.late) || bySum(a.sum, b.sum));
  } else list = rows.filter(r => F === 'all' || r.bucket === F).sort(lateThenOld);
  h += `<section class="stack" id="aging-list"><div class="sec-h"><h2>الزبائن</h2><span>${F === 'late' ? 'الأكثر تأخيرا أولا' : 'المتأخرون أولا ثم الأقدم'}</span></div>
    <div class="chips wrap" role="group" aria-label="تصفية">${chips.map(([k, l, n]) => `<button class="chip" data-act="aging-f" data-f="${k}" aria-pressed="${F === k}">${l}<span class="n">${n}</span></button>`).join('')}</div>
    ${list.length ? `<div class="list">${list.map(agingRow).join('')}</div>` : '<div class="empty"><span>لا يوجد زبائن في هذه الفئة.</span></div>'}</section>`;
  return h;
}
function agingRow(r){
  const t = todayISO(), sub = [], pills = [];
  sub.push(`<span>${r.age ? `آخر دين قبل ${noMarks(daysAr(r.age))}` : 'آخر دين اليوم'}</span>`);
  const lp = r.lastPay ? Math.max(0, daysBetween(r.lastPay, t)) : null;
  sub.push(`<span>${lp === null ? 'لم يسدد بعد' : lp === 0 ? 'آخر تسديد اليوم' : `آخر تسديد قبل ${noMarks(daysAr(lp))}`}</span>`);
  if (r.late) pills.push(`<span class="pill late">متأخر ${noMarks(daysAr(r.late))}</span>`);
  const lines = ['IQD', 'USD'].filter(cur => r.sum[cur] > 0).map(cur => amt(r.sum[cur], cur, 'owe'));
  return `<button class="row" data-act="open-cust" data-id="${r.c.id}"><span class="av">${esc(initial(r.c.name))}</span>
    <span class="main"><span class="name">${esc(r.c.name)}</span><span class="sub">${sub.join('<i class="dot"></i>')}</span>${pills.length ? `<span class="pills">${pills.join('')}</span>` : ''}</span>
    <span class="bal">${lines.join('')}</span></button>`;
}
function monthRange(offset){
  const now = new Date(), ref0 = new Date(now.getFullYear(), now.getMonth() - offset, 1);
  return {start: isoOf(ref0), end: isoOf(new Date(ref0.getFullYear(), ref0.getMonth() + 1, 0)), m: ref0.getMonth(), y: ref0.getFullYear()};
}
function monthReport(){
  const m0 = monthRange(0), m1 = monthRange(1), R = monthRange(ui.monthOffset);
  let h = `<div class="chips" role="group" aria-label="الشهر"><button class="chip" data-act="month" data-o="0" aria-pressed="${ui.monthOffset === 0}">${MONTHS[m0.m]}</button><button class="chip" data-act="month" data-o="1" aria-pressed="${ui.monthOffset === 1}">${MONTHS[m1.m]}</button></div>`;
  if (!st.month || st.monthKey !== R.start) return h + loadingBox();
  const debt = {IQD: 0, USD: 0}, pay = {IQD: 0, USD: 0}, moves = st.month.filter(e => !e.opening && !e.adjust);
  for (const e of moves) { const s = e.type === 'debt' ? debt : pay; s[e.cur] = r2(s[e.cur] + e.amount); }
  const newCust = st.customers.filter(c => { const d = new Date(c.createdAt || 0); return !c.imported && d.getFullYear() === R.y && d.getMonth() === R.m; }).length;
  h += `<div class="stat-grid">
    <div class="stat"><span class="k">ديون جديدة</span><span class="v owe">${amtsInline(debt)}</span></div>
    <div class="stat"><span class="k">تسديدات</span><span class="v cred">${amtsInline(pay)}</span></div>
    <div class="stat"><span class="k">عدد الحركات</span><span class="v">${moves.length}</span></div>
    <div class="stat"><span class="k">زبائن جدد</span><span class="v">${newCust}</span></div></div>`;
  if (!can.seeBalances(me())) return h;
  const top = custRows().filter(r => r.b.IQD > 0 || r.b.USD > 0).sort((a, b) => (b.b.IQD - a.b.IQD) || (b.b.USD - a.b.USD)).slice(0, 5);
  h += `<section class="stack"><div class="sec-h"><h2>أعلى الأرصدة المستحقة حالياً</h2><span>${top.length ? countAr(top.length, 'زبون واحد', 'زبونان', 'زبائن', 'زبوناً') : ''}</span></div>`;
  h += top.length ? `<div class="list">${top.map(r => custRow(r, true)).join('')}</div>` : '<div class="empty"><span>لا توجد ديون مفتوحة.</span></div>';
  return h + '</section>';
}
async function loadMonth(){
  const R = monthRange(ui.monthOffset);
  st.monthKey = R.start; st.month = null;
  try {
    const snap = await getDocs(query(col('entries'), where('date', '>=', R.start), where('date', '<=', R.end)));
    if (st.monthKey !== R.start) return;
    st.month = ents(snap).filter(e => e.status === 'approved');
  } catch (err) { st.month = []; toastErr(err); }
  if (!ui.view && ui.tab === 'reports') render();
}
function loadScript(src){ return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); }); }
const XLSX_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
async function exportExcel(btn, fileName){
  if (btn) btn.disabled = true;
  toast('جاري تجهيز الملف…');
  let ok = false;
  try {
    if (!window.XLSX) await loadScript(XLSX_URL);
    const X = window.XLSX;
    // entries cleared by «تصفير الدفتر» live in the backup taken before the reset, not in later files
    const all = ents(await getDocs(col('entries'))).filter(e => !e.resetAt);
    const byC = {}; for (const e of all) (byC[e.cid] = byC[e.cid] || []).push(e);
    const r1 = [['الزبون', 'الهاتف', 'المنطقة / ملاحظة', 'الرصيد بالدينار', 'الرصيد بالدولار', 'حركات معلقة', 'موعد التسديد', 'الحالة']];
    for (const c of st.customers) {
      const L = byC[c.id] || [], s = summarize(L), d = dueFrom(s.due, s.bal), pn = L.filter(e => e.status === 'pending').length;
      r1.push([c.name, c.phone || '', c.note || '', s.bal.IQD, s.bal.USD, pn, d ? d.due : '', d ? dueText(d) : (s.bal.IQD > 0 || s.bal.USD > 0 ? 'بدون موعد' : 'مسدد')]);
    }
    const r2rows = [['رقم الوصل', 'التاريخ', 'الزبون', 'النوع', 'المبلغ', 'العملة', 'المادة / ملاحظة', 'موعد التسديد', 'الحالة', 'سجلها', 'وقت التسجيل', 'وافق عليها', 'وقت الموافقة', 'سبب الرفض']];
    for (const e of all.slice().sort(sortChrono)) {
      r2rows.push([e.no || '', e.date, (cust(e.cid) || {}).name || '', entryLabel(e), e.amount, CUR_WORD[e.cur], e.note || '', e.due || '', STATUS[e.status] || e.status,
        uname(e.by), stampISO(e.at), e.approvedBy ? uname(e.approvedBy) : '', stampISO(e.approvedAt), e.reason || '']);
    }
    const wb = X.utils.book_new();
    wb.Workbook = {Views: [{RTL: true}]};
    const s1 = X.utils.aoa_to_sheet(r1); s1['!cols'] = [24, 16, 18, 16, 16, 12, 14, 16].map(w => ({wch: w}));
    const s2 = X.utils.aoa_to_sheet(r2rows); s2['!cols'] = [10, 12, 22, 17, 14, 8, 26, 13, 16, 10, 18, 10, 18, 28].map(w => ({wch: w}));
    X.utils.book_append_sheet(wb, s1, 'الأرصدة');
    X.utils.book_append_sheet(wb, s2, 'الحركات');
    // the two-way books come after the customers' sheets, under their own headers, so importing this file back still
    // reads only «الأرصدة»
    for (const B of BOOKS) {
      if (!can.book(B, me()) || B.st.blocked) continue;
      const cl = ents(await getDocs(col(B.ecol)));
      const byP = {}; for (const e of cl) (byP[e[B.key]] = byP[e[B.key]] || []).push(e);
      const r3 = [[B.t.colName, 'الهاتف', 'ملاحظة', `${B.t.in} بالدينار`, `${B.t.out} بالدينار`, `${B.t.in} بالدولار`, `${B.t.out} بالدولار`, 'حركات معلّقة']];
      for (const c of B.st.list) {
        const L = byP[c.id] || [], sm = bSummarize(L), pn = L.filter(e => e.status === 'pending').length;
        r3.push([c.name, c.phone || '', c.note || '', Math.max(0, sm.bal.IQD), Math.max(0, -sm.bal.IQD), Math.max(0, sm.bal.USD), Math.max(0, -sm.bal.USD), pn]);
      }
      const inv = B.invNo ? ['رقم القائمة'] : [];
      const r4 = [['رقم الوصل', 'التاريخ', B.t.colName, 'النوع', ...inv, 'المبلغ', 'العملة', B.invNo ? 'المادة / ملاحظة' : 'ملاحظة', 'موعد التسديد', 'الحالة', 'سجلها', 'وقت التسجيل', 'وافق عليها', 'وقت الموافقة', 'سبب الرفض']];
      for (const e of cl.slice().sort(sortChrono)) {
        r4.push([e.no || '', e.date, (party(B, e[B.key]) || {}).name || '', entryLabel(e) || e.type, ...(B.invNo ? [e.invNo || ''] : []), e.amount, CUR_WORD[e.cur], e.note || '', e.due || '', STATUS[e.status] || e.status,
          uname(e.by), stampISO(e.at), e.approvedBy ? uname(e.approvedBy) : '', stampISO(e.approvedAt), e.reason || '']);
      }
      const s3 = X.utils.aoa_to_sheet(r3); s3['!cols'] = [24, 16, 18, 15, 15, 14, 14, 12].map(w => ({wch: w}));
      const s4 = X.utils.aoa_to_sheet(r4); s4['!cols'] = [10, 12, 22, 12, ...(B.invNo ? [12] : []), 14, 8, 26, 13, 16, 10, 18, 10, 18, 28].map(w => ({wch: w}));
      X.utils.book_append_sheet(wb, s3, B.t.sheet);
      X.utils.book_append_sheet(wb, s4, B.t.sheetEntries);
    }
    const out = X.write(wb, {bookType: 'xlsx', type: 'array'});
    const blob = new Blob([out], {type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = fileName || `دفتر-الديون-${todayISO()}.xlsx`;
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 5000);
    if (me().role === 'owner') {
      const now = Date.now();
      st.shop = Object.assign({}, st.shop, {lastBackupAt: now});
      setDoc(ref('meta', 'shop'), {lastBackupAt: now}, {merge: true}).catch(() => {});
      render();
    }
    toast('تم تنزيل ملف الإكسل. احفظه في بريدك الإلكتروني');
    ok = true;
  } catch (err) { toastErr(err); }
  finally { if (btn) btn.disabled = false; }
  return ok;
}

/* ---------- import from Excel (owner): the paper book's balances, or a backup from this app ---------- */
// Columns are found by their header text, so the book file and the app's own backup both work.
const IMPORT_COLS = {
  name: ['الاسم', 'الزبون', 'اسم الزبون'],
  note: ['المنطقة', 'المنطقة / ملاحظة'],
  phone: ['الهاتف', 'رقم الهاتف', 'رقم الواتساب'],
  IQD: ['دينار', 'الرصيد بالدينار'],
  USD: ['دولار', 'الرصيد بالدولار'],
  due: ['موعد التسديد'],
  page: ['الصفحة'],
  memo: ['ملاحظة', 'ملاحظات', 'التفاصيل', 'تفاصيل']
};
const custKey = (name, note) => `${norm(name)}|${norm(note || '')}`;
// a phone cell: text as written, or a number whose leading 0 Excel dropped (7701234567 → 07701234567)
function normPhone(v){
  if (v == null || v === '') return '';
  const s = typeof v === 'number' ? String(Math.round(v)) : toLatin(String(v)).trim().replace(/\s+/g, ' ');
  return /^7\d{9}$/.test(s) ? '0' + s : s;
}
const phoneOk = p => { const w = waPhone(p); return w.length >= 11 && w.length <= 15; };
// need: 'amount' finds a balances table (name + dinar/dollar); 'phone' finds a numbers table (name + phone)
function findImportTable(X, wb, need){
  for (const sn of wb.SheetNames) {
    const ws = wb.Sheets[sn];
    if (!ws['!ref']) continue;
    const rows = X.utils.sheet_to_json(ws, {header: 1, raw: true, defval: '', blankrows: true});
    const top = X.utils.decode_range(ws['!ref']).s.r;
    for (let h = 0; h < Math.min(rows.length, 30); h++) {
      const heads = rows[h].map(v => norm(v));
      const c = {};
      for (const k of Object.keys(IMPORT_COLS)) { const i = IMPORT_COLS[k].map(a => heads.indexOf(norm(a))).find(x => x >= 0); c[k] = i === undefined ? -1 : i; }
      const ok = need === 'phone' ? c.phone >= 0 : (c.IQD >= 0 || c.USD >= 0);
      if (c.name >= 0 && ok) return {c, rows: rows.slice(h + 1), start: top + h + 2, backup: heads.includes(norm('الرصيد بالدينار'))};
    }
  }
  return null;
}
// Every line of the file goes in as written. A second line with the same name and area is the same
// customer: it adds its own opening entry to that customer instead of being dropped.
function parseImport(found){
  const {c, rows, start, backup} = found, out = [], bad = [];
  const have = new Set(st.customers.map(x => custKey(x.name, x.note))), seen = new Set();
  const cell = (row, i) => i >= 0 && row[i] != null ? row[i] : '';
  const text = v => String(v).trim().replace(/\s+/g, ' ');
  // a cell holds a number, or text such as «150 ألف», «1.5 مليون» or «200$»
  const money = v => {
    if (typeof v === 'number') return {n: v, usd: false};
    const s = toLatin(String(v)).trim();
    if (!s) return {n: 0, usd: false};
    const mult = /مليون/.test(s) ? 1e6 : /[أا]لف/.test(s) ? 1e3 : 1;
    const n = parseAmount(s.replace(/\$|دولار|دينار|د\.ع|مليون|[أا]لف/g, ''));
    return {n: isFinite(n) ? n * mult : NaN, usd: /\$|دولار/.test(s)};
  };
  rows.forEach((row, i) => {
    const name = text(cell(row, c.name)), a = money(cell(row, c.IQD)), d = money(cell(row, c.USD));
    if (!name) { if (a.n || d.n) bad.push(`السطر ${start + i} بدون اسم`); return; }
    if (norm(name) === norm('المجموع')) return;
    if (isNaN(a.n) || isNaN(d.n)) { bad.push(name); return; }
    const IQD = Math.round(a.usd ? 0 : a.n), USD = r2(d.n + (a.usd ? a.n : 0));
    const note = text(cell(row, c.note)), due = text(cell(row, c.due)), key = custKey(name, note);
    out.push({name, note, key, phone: normPhone(cell(row, c.phone)), IQD, USD, page: text(cell(row, c.page)), memo: text(cell(row, c.memo)),
      due: /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : null, skip: have.has(key) ? 'app' : '', extra: !have.has(key) && seen.has(key)});
    seen.add(key);
  });
  return {rows: out, bad, backup};
}
function openImport(){
  sheetState = {kind: 'import', file: '', parsed: null, busy: false, err: ''};
  openSheet(`${sheetHead('استيراد من إكسل', 'أرصدة الدفتر الورقي، أو نسخة احتياطية من التطبيق')}<div class="sheet-body" id="imp-body"></div><div class="sheet-foot" id="imp-foot"></div>`, renderImport);
}
function renderImport(){
  const s = sheetState; if (!s || s.kind !== 'import') return;
  const body = $('#imp-body'), foot = $('#imp-foot'); if (!body || !foot) return;
  const warn = s.err ? `<div class="warnbox">${ic('alert')}<span>${s.err}</span></div>` : '';
  const pick = primary => `<label class="btn ${primary ? 'btn-primary' : 'btn-ghost'} grow filepick">${ic('doc')}${s.parsed ? 'ملف آخر' : 'اختر الملف'}<input type="file" id="imp-file" accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"></label>`;
  if (s.reading) { body.innerHTML = `<div class="empty"><div class="spin" role="status" aria-label="جاري القراءة"></div><span>جاري قراءة الملف…</span></div>`; foot.innerHTML = ''; return; }
  if (!s.parsed) {
    body.innerHTML = `<p class="lead">اختر ملف الإكسل من هاتفك. قبل إضافة أي شيء، ستظهر لك جميع الأسماء والمجاميع.</p>
      <p class="note">${ic('info')}<span>يُضاف كل زبون مع رصيده كحركة واحدة مقبولة. لن تُرسل رسائل واتساب، ولن يتكرر الزبون الموجود في التطبيق.</span></p>${warn}`;
    foot.innerHTML = pick(true);
    return;
  }
  const P = s.parsed, todo = P.rows.filter(r => !r.skip && !r.done), skipped = P.rows.filter(r => r.skip).length;
  const custs = todo.filter(r => !r.extra).length, extras = todo.length - custs;
  const sum = {IQD: 0, USD: 0};
  for (const r of todo) { sum.IQD += r.IQD; sum.USD = r2(sum.USD + r.USD); }
  const line = (k, v) => `<div class="kv"><span>${k}</span><span class="vals">${v}</span></div>`;
  let h = `<div>${line('زبائن سيُضافون', `<b>${custs}</b>`)}${extras ? line('أسطر إضافية للزبون نفسه', `<b>${extras}</b>`) : ''}${line('المجموع بالدينار', amt(sum.IQD, 'IQD'))}${line('المجموع بالدولار', amt(sum.USD, 'USD'))}
    ${skipped ? line('موجودون مسبقاً ولن يُضافوا', `<b>${skipped}</b>`) : ''}</div>`;
  if (P.bad.length) h += `<div class="warnbox soft">${ic('info')}<span>${P.bad.length === 1 ? 'لن يُضاف هذا السطر لأن مبلغه غير مفهوم' : 'لن تُضاف هذه الأسطر لأن مبالغها غير مفهومة'}: ${esc(P.bad.join('، '))}</span></div>`;
  // importing over an existing book adds to it; to make the app match the file, the book is cleared first
  if (st.customers.length && !s.busy) h += `<div class="warnbox soft">${ic('info')}<span>يحتوي التطبيق حالياً على ${countAr(st.customers.length, 'زبون واحد', 'زبونين', 'زبائن', 'زبوناً')}، وسيُضاف الملف إليهم. لكي يطابق التطبيق الملف تماماً، صفّر الدفتر أولاً.</span></div><button class="btn btn-ghost block" data-act="reset">${ic('trash')}تصفير الدفتر</button>`;
  h += warn;
  h += `<div class="list">${P.rows.map(r => {
    const amts = ['IQD', 'USD'].filter(cur => r[cur]).map(cur => amt(Math.abs(r[cur]), cur, r[cur] > 0 ? 'owe' : 'cred')).join('');
    const sub = [];
    if (r.skip) sub.push('<span class="pill off">موجود</span>');
    else if (r.done) sub.push('<span class="pill ok">أُضيف</span>');
    else if (r.extra) sub.push('<span class="pill soon">يُضاف للزبون نفسه</span>');
    if (r.note) sub.push(esc(r.note));
    if (r.phone) sub.push(`<span dir="ltr">${esc(r.phone)}</span>`);
    if (r.memo) sub.push(esc(r.memo));
    return `<div class="imp-row${r.skip || r.done ? ' skip' : ''}"><span class="main"><b>${esc(r.name)}</b>${sub.length ? `<small>${sub.join(' · ')}</small>` : ''}</span><span class="bal">${amts || '<span class="pill ok">مسدد</span>'}</span></div>`;
  }).join('')}</div>`;
  h += `<p class="note">${ic('info')}<span>يُسجَّل كل رصيد في كشف الزبون باسم «${P.backup ? 'رصيد منقول من نسخة احتياطية' : 'رصيد سابق من الدفتر'}»، ويمكنك تعديله أو حذفه لاحقاً.</span></p>`;
  body.innerHTML = h;
  const label = custs ? `استيراد ${countAr(custs, 'زبون واحد', 'زبونين', 'زبائن', 'زبوناً')}` : todo.length ? `استيراد ${countAr(todo.length, 'سطر واحد', 'سطرين', 'أسطر', 'سطراً')}` : 'لا يوجد زبائن جدد';
  foot.innerHTML = s.busy
    ? `<button class="btn btn-primary grow" id="imp-go" disabled>جاري الاستيراد…</button>`
    : `<button class="btn btn-primary grow" id="imp-go" data-act="imp-go" ${todo.length ? '' : 'disabled'}>${ic('check')}${label}</button>${pick(false)}`;
}
async function readImportFile(file){
  const s = sheetState; if (!s || s.kind !== 'import' || !file || s.busy) return;
  Object.assign(s, {file: file.name, parsed: null, err: '', reading: true}); renderImport();
  try {
    if (!window.XLSX) {
      try { await loadScript(XLSX_URL); } catch (err) { throw new Error('reader'); }
    }
    const X = window.XLSX, found = findImportTable(X, X.read(await file.arrayBuffer(), {type: 'array'}));
    if (found) s.parsed = parseImport(found);
    else s.err = 'لم يُعثر في الملف على عمود «الاسم» مع عمود «دينار» أو «دولار». اختر ملف الأرصدة، أو نسخة احتياطية منزّلة من التطبيق.';
  } catch (err) {
    console.warn(err);
    s.err = err && err.message === 'reader' ? 'تعذّر تحميل قارئ الإكسل. تأكد من الاتصال بالإنترنت وحاول مرة أخرى.' : 'تعذّر فتح الملف. تأكد من أنه ملف إكسل (xlsx).';
  }
  s.reading = false;
  if (sheetState === s) renderImport();
}
async function runImport(){
  const s = sheetState; if (!s || s.kind !== 'import' || !s.parsed || s.busy) return;
  const rows = s.parsed.rows, todo = rows.filter(r => !r.skip && !r.done);
  if (!todo.length) { renderImport(); return; }
  if (!navigator.onLine) { s.err = 'يتطلب الاستيراد اتصالاً بالإنترنت.'; renderImport(); return; }
  s.busy = true; s.err = ''; renderImport();
  const m = me(), now = Date.now(), today = todayISO();
  const tally = s.tally || (s.tally = {custs: 0, IQD: 0, USD: 0});
  const base = s.parsed.backup ? 'رصيد منقول من نسخة احتياطية' : 'رصيد سابق من الدفتر';
  const heads = new Map(); for (const r of rows) if (!r.skip && !r.extra) heads.set(r.key, r);
  let seq = m.seq || 0, done = 0;
  const progress = () => { const b = $('#imp-go'); if (b) b.textContent = `جاري الاستيراد… ${done} من ${todo.length}`; };
  progress();
  // One small batch per line (the customer, or another line of the same customer, with its opening entries),
  // so the security rules' per-request document reads stay under Firestore's limit. The SDK sends batches in order.
  const jobs = todo.map((r, i) => {
    const head = heads.get(r.key), t = now - i, b = writeBatch(fs);
    if (!head.cid) head.cid = doc(col('customers')).id;
    if (r === head) {
      b.set(ref('customers', head.cid), {name: r.name, phone: r.phone, note: r.note, limitIQD: 0, limitUSD: 0, createdAt: t, createdBy: m.id,
        bal: {IQD: r.IQD, USD: r.USD}, due: (r.IQD > 0 || r.USD > 0) && r.due ? r.due : null, lastAt: t, imported: true});
    } else {
      const patch = {lastAt: t};
      if (r.IQD) patch['bal.IQD'] = increment(r.IQD);
      if (r.USD) patch['bal.USD'] = increment(r.USD);
      if (r.phone && !head.phone) patch.phone = r.phone;
      b.update(ref('customers', head.cid), patch);
    }
    for (const cur of ['IQD', 'USD']) {
      const v = r[cur]; if (!v) continue;
      seq++;
      b.set(doc(col('entries')), {cid: head.cid, no: `${m.code || 0}-${String(seq).padStart(4, '0')}`, type: v > 0 ? 'debt' : 'pay', amount: Math.abs(v), cur,
        note: base + (r.page ? ` — ص${r.page}` : '') + (r.memo ? ` — ${r.memo}` : ''), date: today, due: v > 0 ? (r.due || null) : null, by: m.id, at: t, serverAt: serverTimestamp(),
        status: 'approved', approvedBy: m.id, approvedAt: t, edits: [], opening: true});
    }
    b.update(ref('users', m.id), {seq});
    return b.commit().then(() => {
      r.done = true; done++; progress();
      if (r === head) tally.custs++;
      tally.IQD += r.IQD; tally.USD = r2(tally.USD + r.USD);
    });
  });
  st.me = Object.assign({}, m, {seq});
  st.inflight++;
  // a line whose batch did not go through is written again on the next press; finished lines are never written twice
  const results = await Promise.allSettled(jobs);
  try {
    const failed = results.find(x => x.status === 'rejected');
    if (failed) throw failed.reason;
    const lb = writeBatch(fs);
    lb.set(doc(col('log')), Object.assign(logOf('import', null), {count: tally.custs, sumIQD: tally.IQD, sumUSD: tally.USD, file: s.file}));
    await lb.commit();
    closeSheet();
    go({tab: 'customers', view: null, q: '', filter: 'all'});
    toast(`تمت إضافة ${countAr(tally.custs, 'زبون واحد', 'زبونين', 'زبائن', 'زبوناً')} مع الأرصدة`);
  } catch (err) {
    console.warn(err);
    s.busy = false;
    s.err = `توقف الاستيراد بعد ${done} من ${todo.length}. اضغط «استيراد» مرة أخرى لإكمال الباقي، ولن يتكرر ما أُضيف.`;
    if (sheetState === s) renderImport();
    toastErr(err);
  } finally { st.inflight--; }
}

/* ---------- reset (owner): clear every customer and debt before importing a new file ----------
   Nothing is hard-deleted (the rules forbid it): customers are archived with a zero balance and
   entries are marked deleted, after the owner has downloaded a full Excel backup. */
function openReset(){
  sheetState = {kind: 'reset', backed: false, busy: false, err: '', word: '', done: 0, total: 0};
  openSheet(`${sheetHead('تصفير الدفتر', 'إزالة جميع الزبائن والديون من التطبيق')}<div class="sheet-body" id="rs-body"></div><div class="sheet-foot" id="rs-foot"></div>`, renderReset);
}
function renderReset(){
  const s = sheetState; if (!s || s.kind !== 'reset') return;
  const body = $('#rs-body'), foot = $('#rs-foot'); if (!body || !foot) return;
  const n = st.customers.length;
  if (!n && !s.busy) {
    body.innerHTML = `<div class="empty">${ic('check')}<span>لا يوجد زبائن أو ديون في التطبيق. يمكنك استيراد ملفك مباشرة.</span></div>`;
    foot.innerHTML = `<button class="btn btn-primary grow" data-act="import">${ic('doc')}استيراد من إكسل</button>`;
    return;
  }
  const t = totals(), ready = s.backed && !s.busy;
  body.innerHTML = `<div>
      <div class="kv"><span>الزبائن</span><b>${n}</b></div>
      <div class="kv"><span>المطلوب بالدينار</span>${amt(t.IQD, 'IQD')}</div>
      <div class="kv"><span>المطلوب بالدولار</span>${amt(t.USD, 'USD')}</div></div>
    <p class="note">${ic('info')}<span>ستُزال جميع هذه البيانات. يبقى الموظفون والإعدادات وسجل الحركات، ولن تُرسل أي رسائل للزبائن.</span></p>
    <div class="step${s.backed ? ' done' : ''}"><b>١. نزّل نسخة احتياطية</b><span>ملف إكسل بجميع الديون الحالية. يمكنك استيرادها لاحقاً من «استيراد من إكسل» عند الحاجة.</span>
      <button class="btn ${s.backed ? 'btn-ghost' : 'btn-primary'} block" data-act="rs-backup" ${s.busy ? 'disabled' : ''}>${ic(s.backed ? 'check' : 'download')}${s.backed ? 'تم تنزيل النسخة' : 'تنزيل النسخة'}</button></div>
    <div class="step${s.backed ? '' : ' off'}"><b>٢. اكتب «امسح» للتأكيد</b>
      <input class="input" id="rs-word" autocomplete="off" placeholder="امسح" value="${esc(s.word)}" ${ready ? '' : 'disabled'}></div>
    ${s.err ? `<div class="warnbox">${ic('alert')}<span>${s.err}</span></div>` : ''}`;
  foot.innerHTML = `<button class="btn btn-danger grow" id="rs-go" data-act="rs-go" ${ready ? '' : 'disabled'}>${ic('trash')}${s.busy ? `جاري المسح… ${s.done} من ${s.total}` : 'مسح جميع الديون'}</button>`;
}
function resetProgress(){ const s = sheetState, b = $('#rs-go'); if (s && b) b.textContent = `جاري المسح… ${s.done} من ${s.total}`; }
async function resetBackup(btn){
  const s = sheetState; if (!s || s.kind !== 'reset' || s.busy) return;
  const ok = await exportExcel(btn, `دفتر-الديون-قبل-التصفير-${todayISO()}.xlsx`);
  if (!ok || sheetState !== s) return;
  s.backed = true; s.err = ''; renderReset();
  const w = $('#rs-word'); if (w) w.focus({preventScroll: true});
}
async function runReset(){
  const s = sheetState; if (!s || s.kind !== 'reset' || s.busy || !s.backed) return;
  if (norm(s.word) !== norm('امسح')) { s.err = 'اكتب كلمة «امسح» في المربع لتأكيد المسح.'; renderReset(); return; }
  if (!navigator.onLine) { s.err = 'يتطلب المسح اتصالاً بالإنترنت.'; renderReset(); return; }
  Object.assign(s, {busy: true, err: '', done: 0, total: 0}); renderReset();
  const m = me(), now = Date.now();
  st.inflight++;
  try {
    const [cs, es] = await Promise.all([getDocsFromServer(col('customers')), getDocsFromServer(col('entries'))]);
    const ops = [];
    cs.forEach(d => { if (!d.data().archived) ops.push({k: 'c', id: d.id}); });
    es.forEach(d => { const e = d.data(); if (e.status !== 'deleted') ops.push({k: 'e', id: d.id, status: e.status}); });
    const nC = ops.filter(o => o.k === 'c').length, nE = ops.length - nC;
    s.total = ops.length; resetProgress();
    // five documents per request keeps the security rules' document reads under Firestore's per-request limit
    for (let i = 0; i < ops.length; i += 5) {
      const b = writeBatch(fs);
      for (const o of ops.slice(i, i + 5)) {
        if (o.k === 'c') b.update(ref('customers', o.id), {archived: true, archivedAt: now, archivedBy: m.id, bal: {IQD: 0, USD: 0}, due: null});
        else b.update(ref('entries', o.id), {status: 'deleted', prevStatus: o.status, deletedBy: m.id, deletedAt: now, resetAt: now});
      }
      await b.commit();
      s.done = Math.min(ops.length, i + 5); resetProgress();
    }
    const lb = writeBatch(fs);
    lb.set(doc(col('log')), Object.assign(logOf('reset', null), {customers: nC, entries: nE}));
    await lb.commit();
    closeSheet();
    go({tab: 'customers', view: null, q: '', filter: 'all'});
    toast('تم مسح جميع الديون. يمكنك الآن استيراد الملف الجديد');
  } catch (err) {
    console.warn(err);
    s.busy = false;
    s.err = `توقف المسح بعد ${s.done} من ${s.total}. اضغط «مسح جميع الديون» مرة أخرى لإكماله.`;
    if (sheetState === s) renderReset();
    toastErr(err);
  } finally { st.inflight--; }
}

/* ---------- phone numbers from Excel: fills customers' numbers, never touches their debts ----------
   A row finds its customer by name and area, or by name alone when only one customer has it. */
function openPhones(){
  sheetState = {kind: 'phones', file: '', plan: null, busy: false, reading: false, err: ''};
  openSheet(`${sheetHead('أرقام الهواتف من إكسل', 'تُحفظ للزبائن الحاليين دون تغيير ديونهم')}<div class="sheet-body" id="ph-body"></div><div class="sheet-foot" id="ph-foot"></div>`, renderPhones);
}
function planPhones(found){
  const {c, rows, start} = found, cell = (row, i) => i >= 0 && row[i] != null ? row[i] : '';
  const text = v => String(v).trim().replace(/\s+/g, ' ');
  const byKey = new Map(), byName = new Map();
  for (const x of st.customers) { byKey.set(custKey(x.name, x.note), x); const n = norm(x.name); byName.set(n, byName.has(n) ? null : x); }
  const plan = {update: new Map(), same: 0, missing: [], bad: [], empty: 0};
  rows.forEach((row, i) => {
    const name = text(cell(row, c.name)); if (!name || norm(name) === norm('المجموع')) return;
    const phone = normPhone(cell(row, c.phone));
    if (!phone) { plan.empty++; return; }
    const cu = byKey.get(custKey(name, text(cell(row, c.note)))) || byName.get(norm(name));
    if (!cu) { plan.missing.push(`${name} (السطر ${start + i})`); return; }
    if (!phoneOk(phone)) { plan.bad.push(`${name}: ${phone}`); return; }
    if (waPhone(cu.phone) === waPhone(phone)) { plan.same++; return; }
    plan.update.set(cu.id, {cu, phone});   // the same customer twice: the later line wins
  });
  return plan;
}
function renderPhones(){
  const s = sheetState; if (!s || s.kind !== 'phones') return;
  const body = $('#ph-body'), foot = $('#ph-foot'); if (!body || !foot) return;
  const warn = s.err ? `<div class="warnbox">${ic('alert')}<span>${s.err}</span></div>` : '';
  const pick = primary => `<label class="btn ${primary ? 'btn-primary' : 'btn-ghost'} grow filepick">${ic('doc')}${s.plan ? 'ملف آخر' : 'اختر الملف'}<input type="file" id="ph-file" accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"></label>`;
  if (!st.customers.length) {
    body.innerHTML = `<div class="empty">${ic('users')}<span>لا يوجد زبائن في التطبيق. استورد الملف من «استيراد من إكسل»، وستُضاف الأرقام الموجودة فيه معه.</span></div>`;
    foot.innerHTML = `<button class="btn btn-primary grow" data-act="import">${ic('doc')}استيراد من إكسل</button>`;
    return;
  }
  if (s.reading) { body.innerHTML = `<div class="empty"><div class="spin" role="status" aria-label="جاري القراءة"></div><span>جاري قراءة الملف…</span></div>`; foot.innerHTML = ''; return; }
  if (!s.plan) {
    body.innerHTML = `<p class="lead">اختر ملف الإكسل الذي يحتوي على عمود «الاسم» وعمود «الهاتف». يُحفظ كل رقم للزبون الذي يحمل الاسم نفسه في التطبيق.</p>
      <p class="note">${ic('info')}<span>لن تتغير الديون أو الحركات، ولن يُضاف أي زبون جديد. ستظهر لك جميع الأرقام قبل الحفظ.</span></p>${warn}`;
    foot.innerHTML = pick(true);
    return;
  }
  const P = s.plan, ups = [...P.update.values()].filter(u => !u.done);
  const line = (k, v) => `<div class="kv"><span>${k}</span><span class="vals"><b>${v}</b></span></div>`;
  let h = `<div>${line('أرقام سيتم حفظها', ups.length)}${P.same ? line('مطابقة للرقم الحالي', P.same) : ''}</div>`;
  if (P.missing.length) h += `<div class="warnbox soft">${ic('info')}<span>${P.missing.length === 1 ? 'لم يُعثر في التطبيق على هذا الاسم، لذا لن يُحفظ رقمه' : 'لم يُعثر في التطبيق على الأسماء التالية، لذا لن تُحفظ أرقامها'}: ${esc(P.missing.join('، '))}</span></div>`;
  if (P.bad.length) h += `<div class="warnbox soft">${ic('info')}<span>${P.bad.length === 1 ? 'رقم غير صحيح لن يُحفظ' : 'أرقام غير صحيحة لن تُحفظ'}: ${esc(P.bad.join('، '))}</span></div>`;
  h += warn;
  if (ups.length) h += `<div class="list">${ups.map(u => `<div class="imp-row"><span class="main"><b>${esc(u.cu.name)}</b><small>${[u.cu.note ? esc(u.cu.note) : '', u.cu.phone ? `بدلاً من <span dir="ltr">${esc(u.cu.phone)}</span>` : ''].filter(Boolean).join(' · ')}</small></span><span class="bal" dir="ltr">${esc(u.phone)}</span></div>`).join('')}</div>`;
  body.innerHTML = h;
  foot.innerHTML = s.busy
    ? `<button class="btn btn-primary grow" id="ph-go" disabled>جاري الحفظ…</button>`
    : `<button class="btn btn-primary grow" id="ph-go" data-act="ph-go" ${ups.length ? '' : 'disabled'}>${ic('check')}${ups.length ? `حفظ ${countAr(ups.length, 'رقم واحد', 'رقمين', 'أرقام', 'رقماً')}` : 'لا توجد أرقام جديدة'}</button>${pick(false)}`;
}
async function readPhonesFile(file){
  const s = sheetState; if (!s || s.kind !== 'phones' || !file || s.busy) return;
  Object.assign(s, {file: file.name, plan: null, err: '', reading: true}); renderPhones();
  try {
    if (!window.XLSX) { try { await loadScript(XLSX_URL); } catch (err) { throw new Error('reader'); } }
    const X = window.XLSX, found = findImportTable(X, X.read(await file.arrayBuffer(), {type: 'array'}), 'phone');
    if (found) s.plan = planPhones(found);
    else s.err = 'لم يُعثر في الملف على عمود «الاسم» مع عمود «الهاتف».';
  } catch (err) {
    console.warn(err);
    s.err = err && err.message === 'reader' ? 'تعذّر تحميل قارئ الإكسل. تأكد من الاتصال بالإنترنت وحاول مرة أخرى.' : 'تعذّر فتح الملف. تأكد من أنه ملف إكسل (xlsx).';
  }
  s.reading = false;
  if (sheetState === s) renderPhones();
}
async function runPhones(){
  const s = sheetState; if (!s || s.kind !== 'phones' || !s.plan || s.busy) return;
  const ups = [...s.plan.update.values()].filter(u => !u.done);
  if (!ups.length) return;
  if (!navigator.onLine) { s.err = 'يتطلب الحفظ اتصالاً بالإنترنت.'; renderPhones(); return; }
  s.busy = true; s.err = ''; renderPhones();
  st.inflight++;
  try {
    // five customers per request keeps the security rules' document reads under Firestore's limit
    for (let i = 0; i < ups.length; i += 5) {
      const b = writeBatch(fs), part = ups.slice(i, i + 5);
      for (const u of part) b.update(ref('customers', u.cu.id), {phone: u.phone});
      await b.commit();
      part.forEach(u => { u.done = true; });
      const g = $('#ph-go'); if (g) g.textContent = `جاري الحفظ… ${Math.min(ups.length, i + 5)} من ${ups.length}`;
    }
    const total = [...s.plan.update.values()].length;
    const lb = writeBatch(fs);
    lb.set(doc(col('log')), Object.assign(logOf('phones', null), {count: total, file: s.file}));
    await lb.commit();
    closeSheet(); render();
    toast(`تم حفظ ${countAr(total, 'رقم واحد', 'رقمين', 'أرقام', 'رقماً')} للزبائن`);
  } catch (err) {
    console.warn(err);
    s.busy = false;
    s.err = 'توقف الحفظ قبل اكتماله. اضغط «حفظ» مرة أخرى لإكمال الباقي.';
    if (sheetState === s) renderPhones();
    toastErr(err);
  } finally { st.inflight--; }
}

/* ---------- more (owner) ---------- */
// The nightly copy that the notifications script makes in the owner's Google Drive (Backup.gs in that project) records
// itself in meta/shop: autoBackup on success, autoBackupError on failure. A day and a bit without a new copy means it
// stopped. The texts carry no diacritics, as the owner asked.
function autoBackupState(){
  const ab = st.shop.autoBackup, er = st.shop.autoBackupError;
  if (!ab && !er) return null;
  return {ab, er, ok: !!ab && Date.now() - ab.at < 30 * 36e5 && !(er && er.at > ab.at)};
}
function autoBackupRow(){
  const s = autoBackupState(); if (!s) return '';
  const last = s.ab ? `آخر نسخة ${fmtStamp(s.ab.at)}` : 'لم تنجح أي نسخة بعد';
  const sub = s.ok ? `كل ليلة في Google Drive، مجلد «نسخ دفتر الديون». ${last}` : `<span class="pill late">متوقف</span> ${last}`;
  const inner = `<span class="mi">${ic('download')}</span><span class="main"><span class="name">النسخ الاحتياطي التلقائي</span><span class="sub">${sub}</span></span>${ic('back', 'flip')}`;
  return s.ab && s.ab.folder ? `<a class="row" href="https://drive.google.com/drive/folders/${encodeURIComponent(s.ab.folder)}" target="_blank" rel="noopener">${inner}</a>` : `<div class="row">${inner}</div>`;
}
function moreScreen(){
  const team = st.users.filter(u => u.role !== 'owner' && !u.removed), waiting = team.filter(u => !u.active && !u.code).length;
  return `<div class="titlebar"><h1 class="h1">المزيد</h1></div>
    <section class="about"><img class="app-icon sm" src="icons/icon-192.png" alt=""><div><b>دفتر الديون</b><small>${esc(st.shop.name)}</small></div></section>
    <div class="list">
      <button class="row" data-act="go" data-v="log"><span class="mi">${ic('list')}</span><span class="main"><span class="name">سجل الحركات</span><span class="sub">كل تسجيل وموافقة ورفض وتعديل وحذف، ومن قام به</span></span>${ic('back', 'flip')}</button>
      <button class="row" data-act="go" data-v="users"><span class="mi">${ic('shield')}</span><span class="main"><span class="name">الموظفون والصلاحيات</span><span class="sub">${waiting ? `<span class="pill wait">${countAr(waiting, 'حساب واحد بانتظار التفعيل', 'حسابان بانتظار التفعيل', 'حسابات بانتظار التفعيل', 'حساباً بانتظار التفعيل')}</span>` : countAr(team.length + 1, 'مستخدم واحد', 'مستخدمان', 'مستخدمين', 'مستخدماً')}</span></span>${ic('back', 'flip')}</button>
      <button class="row" data-act="go" data-v="settings"><span class="mi">${ic('store')}</span><span class="main"><span class="name">إعدادات المحل</span><span class="sub">الاسم والرقم اللذان يظهران في الرسائل</span></span>${ic('back', 'flip')}</button>
      ${autoBackupRow()}
      <button class="row" data-act="import"><span class="mi">${ic('doc')}</span><span class="main"><span class="name">استيراد من إكسل</span><span class="sub">أرصدة الدفتر الورقي، أو نسخة احتياطية</span></span>${ic('back', 'flip')}</button>
      <button class="row" data-act="phones"><span class="mi">${ic('phone')}</span><span class="main"><span class="name">أرقام الهواتف من إكسل</span><span class="sub">حفظ أرقام الزبائن دون تغيير ديونهم</span></span>${ic('back', 'flip')}</button>
      <button class="row" data-act="reset"><span class="mi danger">${ic('trash')}</span><span class="main"><span class="name">تصفير الدفتر</span><span class="sub">إزالة جميع الزبائن والديون قبل استيراد ملف جديد</span></span>${ic('back', 'flip')}</button>
      ${isStandalone() ? '' : `<button class="row" data-act="install"><span class="mi">${ic('phoneapp')}</span><span class="main"><span class="name">تثبيت التطبيق على الهاتف</span><span class="sub">لتظهر أيقونة محمود ناجي على الشاشة الرئيسية</span></span>${ic('back', 'flip')}</button>`}
    </div>`;
}
const FIELD_AR = {type: 'النوع', amount: 'المبلغ', cur: 'العملة', note: 'الملاحظة', date: 'التاريخ', due: 'موعد التسديد', invNo: 'رقم القائمة'};
function changesText(ch, cur){
  return Object.keys(ch || {}).map(k => {
    const [a, b] = ch[k];
    const f = v => k === 'amount' ? amtText(v, ch.cur ? ch.cur[1] : cur) : k === 'cur' ? CUR_WORD[v] : (k === 'date' || k === 'due') ? (v ? fmtDate(v) : 'بدون') : (v || 'فارغة');
    return `${FIELD_AR[k]} من ${f(a)} إلى ${f(b)}`;
  }).join('، ');
}
function logText(ev){
  const who = esc(uname(ev.by)), cn = ev.cname ? `<b>${esc(ev.cname)}</b>` : '';
  const withN = n => n ? ` مع ${countAr(n, 'حركة واحدة', 'حركتين', 'حركات', 'حركة')}` : '';
  const B = ev.coid ? BOOK.co : ev.pid ? BOOK.pv : null;
  if (B) {
    const pn = ev[B.nameKey], con = pn ? `<b>${esc(pn)}</b>` : B.t.fallback, acc = B.t.acc(con), T = B.types[ev.etype];
    const cw = T ? `${ev.opening ? `رصيد سابق (${T.sign > 0 ? B.t.in : B.t.out})` : T.l} ${amtText(ev.amount, ev.cur)}` : '';
    switch (ev.type) {
      case 'create': return `${who} سجّل ${cw} في حساب ${acc}`;
      case 'approve': return `${who} وافق على ${cw} في حساب ${acc}`;
      case 'reject': return `${who} رفض ${cw} في حساب ${acc}${ev.reason ? `: ${esc(ev.reason)}` : ''}`;
      case 'edit': return `${who} عدّل الوصل <span dir="ltr">${noTag(ev.no)}</span> في حساب ${acc}: ${esc(changesText(ev.changes, ev.cur))}`;
      case 'delete': return `${who} حذف ${cw} من حساب ${acc}`;
      case 'restore': return `${who} استعاد ${cw} إلى حساب ${acc}`;
      case `${B.id}_add`: return `${who} ${B.t.logAdd(con)}`;
      case `${B.id}_edit`: return `${who} ${B.t.logEdit(con)}`;
      case `${B.id}_remove`: { const was = ['IQD', 'USD'].filter(c => ev.bal && ev.bal[c]).map(c => bRunText(B, ev.bal[c], c));
        return `${who} ${B.t.rm.logRemove(con)}${withN(ev.entries)}${was.length ? `، ${B.t.rm.was} ${was.join(' و ')}` : ''}`; }
      case `${B.id}_restore`: return `${who} ${B.t.rm.logRestore(con)}${withN(ev.entries)}`;
    }
    return '';
  }
  const what = ev.etype ? `${ev.adjust ? adjLabel(ev.etype) : ev.etype === 'debt' ? 'دين' : 'تسديد'} ${amtText(ev.amount, ev.cur)}` : '';
  switch (ev.type) {
    case 'create': return ev.etype === 'pay' ? `${who} سجّل ${what} من ${cn}` : `${who} سجّل ${what} على ${cn}`;
    case 'approve': return `${who} وافق على ${what} في حساب ${cn}`;
    case 'reject': return `${who} رفض ${what} في حساب ${cn}${ev.reason ? `: ${esc(ev.reason)}` : ''}`;
    case 'edit': return `${who} عدّل الوصل <span dir="ltr">${noTag(ev.no)}</span> في حساب ${cn}: ${esc(changesText(ev.changes, ev.cur))}`;
    case 'delete': return `${who} حذف ${what} من حساب ${cn}`;
    case 'restore': return `${who} استعاد ${what} إلى حساب ${cn}`;
    case 'customer_add': return `${who} أضاف الزبون ${cn}`;
    case 'customer_edit': return `${who} عدّل بيانات ${cn}`;
    case 'adjust': return `${who} عدّل رصيد ${cn} من ${balText(ev.from || 0, ev.cur)} إلى ${balText(ev.to || 0, ev.cur)}${ev.note ? `: ${esc(ev.note)}` : ''}`;
    case 'customer_remove': { const was = ['IQD', 'USD'].filter(c => ev.bal && ev.bal[c]).map(c => balText(ev.bal[c], c));
      return `${who} حذف الزبون ${cn}${withN(ev.entries)}${was.length ? `، وكان رصيده ${was.join(' و ')}` : ''}`; }
    case 'customer_restore': return `${who} استعاد الزبون ${cn}${withN(ev.entries)}`;
    case 'user_role': return `${who} غيّر المسمى الوظيفي لحساب ${esc(ev.name)} إلى ${ROLES[ev.role] || ''}`;
    case 'user_perm': return `${who} ${ev.on ? 'منح' : 'سحب من'} ${esc(ev.name)} صلاحية «${PERM_SHORT[ev.perm] || ''}»`;
    case 'user_active': return `${who} ${ev.active ? 'فعّل' : 'أوقف'} حساب ${esc(ev.name)}`;
    case 'user_removed': return `${who} أزال حساب ${esc(ev.name)}`;
    case 'user_restored': return `${who} استعاد حساب ${esc(ev.name)}`;
    case 'settings': return `${who} عدّل إعدادات المحل`;
    case 'notify_on': return `${who} فعّل الإشعارات على جهازه${ev.label ? ` (${esc(ev.label)})` : ''}`;
    case 'notify_off': return `${who} أوقف الإشعارات على جهازه${ev.label ? ` (${esc(ev.label)})` : ''}`;
    case 'import': return `${who} استورد ${countAr(ev.count || 0, 'زبوناً واحداً', 'زبونين', 'زبائن', 'زبوناً')} مع الأرصدة من ملف إكسل${ev.file ? ` <span dir="auto">(${esc(ev.file)})</span>` : ''}`;
    case 'phones': return `${who} حفظ أرقام هواتف ${countAr(ev.count || 0, 'زبون واحد', 'زبونين', 'زبائن', 'زبوناً')} من ملف إكسل${ev.file ? ` <span dir="auto">(${esc(ev.file)})</span>` : ''}`;
    case 'reset': return `${who} صفّر الدفتر وأزال ${countAr(ev.customers || 0, 'زبوناً واحداً', 'زبونين', 'زبائن', 'زبوناً')} و${countAr(ev.entries || 0, 'حركة واحدة', 'حركتين', 'حركات', 'حركة')}`;
  }
  return '';
}
const EV_IC = {adjust: 'edit', customer_remove: 'trash', customer_restore: 'undo', co_remove: 'trash', co_restore: 'undo', pv_remove: 'trash', pv_restore: 'undo', co_add: 'building', co_edit: 'edit', pv_add: 'lock', pv_edit: 'edit', create: 'plus', approve: 'check', reject: 'x', edit: 'edit', delete: 'trash', restore: 'undo', customer_add: 'user', customer_edit: 'edit', user_role: 'shield', user_perm: 'shield', user_active: 'shield', settings: 'store', import: 'doc', reset: 'trash', phones: 'phone', user_removed: 'trash', user_restored: 'undo', notify_on: 'bell', notify_off: 'bell'};
function logScreen(){
  if (!st.logList) return loadingBox();
  let h = '<p class="lead">يُحفظ هنا كل ما يجري في الدفتر، ولا يمكن لأحد مسحه. ومن هنا تستعيد ما حُذف من حركات وزبائن.</p>';
  if (!st.logList.length) return h + `<div class="empty">${ic('list')}<span>لا توجد حركات بعد.</span></div>`;
  let lastDay = '', open = false;
  for (const ev of st.logList) {
    const day = isoOf(new Date(ev.at));
    if (day !== lastDay) { if (open) h += '</div>'; const rd = relDay(day); h += `<div class="day-h">${rd === 'اليوم' || rd === 'أمس' ? rd + '، ' + fmtDate(day) : fmtDate(day)}</div><div class="list">`; lastDay = day; open = true; }
    const e = ev.eid ? ent(ev.eid) : null;
    const restore = ev.type === 'delete' && ev.eid ? `<button class="mini" data-act="restore" data-id="${ev.eid}" data-b="${ev.coid ? 'co' : ev.pid ? 'pv' : ''}">${ic('undo')}استعادة</button>` : '';
    // a removed account comes back from the line that removed it, while that removal still stands
    const RA = {customer_remove: ACCOUNT.cust, co_remove: ACCOUNT.co, pv_remove: ACCOUNT.pv}[ev.type];
    const gone = RA && ev[RA.key] ? RA.get(ev[RA.key]) : null;
    const accBack = gone && gone.archived && gone.archivedAt === ev.archivedAt ? `<button class="mini" data-act="restore-cust" data-a="${RA.id}" data-id="${ev[RA.key]}">${ic('undo')}استعادة</button>` : '';
    // an entry of a removed account comes back with it, not on its own
    const EA = ev.coid ? ACCOUNT.co : ev.pid ? ACCOUNT.pv : ev.cid ? ACCOUNT.cust : null;
    const away = EA && (EA.get(ev[EA.key]) || {}).archived;
    h += `<div class="ev"><span class="ev-ic ${ev.type}">${ic(EV_IC[ev.type] || 'info')}</span><div class="ev-body"><p>${logText(ev)}</p><small>${fmtTime(ev.at)}</small></div>${restore && !away && (!e || e.status === 'deleted') ? restore : accBack}</div>`;
  }
  return h + (open ? '</div>' : '');
}
function usersScreen(){
  const link = appLink();
  let h = `<p class="lead">يفتح كل موظف رابط التطبيق من هاتفه وينشئ حساباً ببريده الإلكتروني، ثم يظهر هنا لتفعيله وتحديد صلاحياته.</p>
    <div class="linkbox"><span dir="ltr">${esc(link)}</span><button class="mini" data-act="copy" data-text="${esc(link)}">${ic('copy')}نسخ الرابط</button></div>`;
  const waiting = st.users.filter(u => u.role !== 'owner' && !u.removed && !u.active && !u.code);
  if (waiting.length) h += `<section class="stack"><div class="sec-h"><h2>بانتظار التفعيل</h2><span>${waiting.length}</span></div><div class="list">${waiting.map(u =>
    `<div class="urow"><span class="av">${esc(initial(u.name))}</span><span class="main"><b>${esc(u.name)}</b><small dir="ltr">${esc(u.email || '')}</small></span><button class="iconbtn danger" data-act="rm-user" data-id="${u.id}" aria-label="إزالة حساب ${esc(u.name)}">${ic('trash')}</button><button class="btn btn-primary" data-act="activate" data-id="${u.id}">تفعيل</button></div>`).join('')}</div></section>`;
  h += '<div class="list">';
  for (const u of st.users.filter(x => x.role === 'owner' || (!x.removed && (x.active || x.code)))) {
    if (u.role === 'owner') { h += `<div class="row" style="cursor:default"><span class="av">${esc(initial(u.name))}</span><span class="main"><span class="name">${esc(u.name)}</span><span class="sub">صاحب الدفتر، ولديه جميع الصلاحيات</span></span><span class="role owner">المدير</span></div>`; continue; }
    const on = PERMS.filter(p => u.perms && u.perms[p.k]);
    const bell = NOTIFY_PERMS.some(p => nPerm(u, p.k)) ? '<span class="pill off">الإشعارات</span>' : '';
    const pills = !u.active ? '<span class="pill late">الحساب موقوف</span>' : on.length || bell ? on.map(p => `<span class="pill ${p.k === 'messages' ? 'ok' : 'off'}">${PERM_SHORT[p.k]}</span>`).join('') + bell : '<span class="pill off">تسجيل فقط</span>';
    h += `<button class="row" data-act="edit-user" data-id="${u.id}"><span class="av">${esc(initial(u.name))}</span><span class="main"><span class="name">${esc(u.name)} <span class="role">${ROLES[u.role]}</span></span><span class="pills">${pills}</span></span>${ic('back', 'flip')}</button>`;
  }
  h += '</div>';
  const removed = st.users.filter(u => u.role !== 'owner' && u.removed);
  if (removed.length) h += `<section class="stack"><div class="sec-h"><h2>حسابات مُزالة</h2><span>${removed.length}</span></div><div class="list">${removed.map(u =>
    `<div class="urow"><span class="av">${esc(initial(u.name))}</span><span class="main"><b>${esc(u.name)}</b><small dir="ltr">${esc(u.email || '')}</small></span><button class="mini" data-act="unrm-user" data-id="${u.id}">${ic('undo')}استعادة</button></div>`).join('')}</div></section>`;
  h += `<section class="stack"><div class="sec-h"><h2>صلاحيات خاصة بك</h2></div><div class="list perm" style="padding:0 14px">${OWNER_ONLY.map(x => `<div class="kv"><span>${x}</span>${ic('shield')}</div>`).join('')}</div></section>`;
  return h;
}
// Accounts are never deleted (the rules forbid it, and old receipts keep showing who wrote them):
// a removed account is switched off, leaves every list, and can be brought back.
function openRemoveUser(id){
  const u = userById(id); if (!u || u.role === 'owner') return;
  openSheet(`${sheetHead(`إزالة حساب ${esc(u.name)}؟`, u.email ? `<span dir="ltr">${esc(u.email)}</span>` : '')}
    <div class="sheet-body"><p class="lead" style="color:var(--ink)">لن يتمكن من الدخول إلى التطبيق، وسيختفي من قائمة الموظفين. تبقى الحركات التي سجّلها باسمه في الدفتر والسجل.</p>
      <p class="note">${ic('info')}<span>يمكنك استعادته عند الحاجة من «حسابات مُزالة» أسفل صفحة الموظفين.</span></p></div>
    <div class="sheet-foot"><button class="btn btn-danger grow" data-act="rm-user-go" data-id="${u.id}">${ic('trash')}إزالة الحساب</button><button class="btn btn-ghost grow" data-act="close-sheet">إلغاء</button></div>`);
}
function settingsScreen(){
  return `<form class="form" id="settings-form" novalidate>
    <p class="lead">تظهر هذه المعلومات في كل رسالة واتساب تصل إلى الزبون.</p>
    <div class="field"><label for="s-name">اسم المحل</label><input class="input" id="s-name" value="${esc(st.shop.name)}" autocomplete="organization"></div>
    <div class="field"><label for="s-phone">رقم المحل للاستفسار</label><input class="input" id="s-phone" dir="ltr" inputmode="tel" placeholder="07XX XXX XXXX" value="${esc(st.shop.phone)}"></div>
    <button class="btn btn-primary block" type="submit">حفظ</button></form>`;
}

/* ---------- sheets ---------- */
function openSheet(html, onMount){
  $('#sheet-root').innerHTML = `<div class="scrim" data-scrim="1"><div class="sheet" role="dialog" aria-modal="true">${html}</div></div>`;
  document.documentElement.classList.add('lock');
  if (onMount) onMount();
}
function closeSheet(){ $('#sheet-root').innerHTML = ''; document.documentElement.classList.remove('lock'); sheetState = null; }
const sheetHead = (title, sub) => `<div class="sheet-head"><div class="sheet-tt"><h2 class="sheet-title">${title}</h2>${sub ? `<span class="sheet-sub">${sub}</span>` : ''}</div><button class="iconbtn" data-act="close-sheet" aria-label="إغلاق">${ic('x')}</button></div>`;
function openMessage(title, cid, text){
  openMessageTo(title, cust(cid) || {name: '', phone: ''}, text, 'لا يوجد رقم لهذا الزبون، لذا سيطلب منك واتساب اختيار المحادثة بنفسك. يمكنك إضافة رقمه من «تعديل».');
}
function openMessageTo(title, c, text, noPhone){
  openSheet(`${sheetHead(esc(title), `إلى ${esc(c.name)}${c.phone ? ` · <span dir="ltr">${esc(c.phone)}</span>` : ''}`)}
    <div class="sheet-body"><div class="bubble" id="msg">${esc(text)}</div>
    ${c.phone ? '' : `<p class="note">${ic('info')}<span>${noPhone}</span></p>`}</div>
    <div class="sheet-foot"><a class="btn btn-wa grow" href="${esc(waHref(c, text))}" target="_blank" rel="noopener">${ic('wa')}فتح واتساب</a><button class="btn btn-ghost" data-act="copy-msg">${ic('copy')}نسخ</button></div>`);
}
const messageFor = (e, b) => e.type === 'debt' ? ['رسالة الدين للزبون', msgDebt(e, b)] : ['وصل التسديد للزبون', msgPay(e, b)];
function withEffect(b, e){ const n = {IQD: b.IQD, USD: b.USD}; n[e.cur] = r2(n[e.cur] + effect(e)); return n; }

/* ---------- send the statement to every customer who owes ----------
   WhatsApp lets a page open one chat with a ready message, not send for the user, so this walks the
   list: each tap opens one customer's statement in WhatsApp. Who got it today is remembered on this
   phone; a number typed next to a customer without one is saved to that customer. */
const bulkKey = () => `daftar-bulk-${todayISO()}`;
function bulkLoad(){ try { return new Set(JSON.parse(localStorage.getItem(bulkKey()) || '[]')); } catch (err) { return new Set(); } }
function bulkSave(set){ try { localStorage.setItem(bulkKey(), JSON.stringify([...set])); } catch (err) {} }
async function openBulk(){
  sheetState = {kind: 'bulk', byC: null, sent: bulkLoad(), phones: {}, err: ''};
  const s = sheetState;
  openSheet(`${sheetHead('إرسال كشف الحساب للجميع', '<span id="bk-sub"></span>')}<div class="sheet-body" id="bk-body"></div><div class="sheet-foot" id="bk-foot"></div>`, renderBulk);
  try {
    const byC = {};
    for (const e of ents(await getDocs(col('entries')))) if (e.status === 'approved') (byC[e.cid] = byC[e.cid] || []).push(e);
    s.byC = byC;
  } catch (err) { s.err = 'تعذّر جلب الحسابات. تأكد من الاتصال بالإنترنت وحاول مرة أخرى.'; toastErr(err); }
  if (sheetState === s) renderBulk();
}
function bulkRows(){
  const s = sheetState, out = [];
  for (const c of st.customers) {
    const L = s.byC[c.id] || [], b = summarize(L).bal;
    if (b.IQD > 0 || b.USD > 0) out.push({c, b, L});
  }
  return out;
}
const bulkPhone = (s, c) => (s.phones[c.id] !== undefined ? s.phones[c.id] : c.phone) || '';
const bulkHref = (s, r) => waHref({phone: bulkPhone(s, r.c)}, msgStatement(r.c.id, r.L));
function renderBulk(){
  const s = sheetState; if (!s || s.kind !== 'bulk') return;
  const body = $('#bk-body'), foot = $('#bk-foot'), sub = $('#bk-sub'); if (!body || !foot) return;
  if (s.err) { body.innerHTML = `<div class="warnbox">${ic('alert')}<span>${s.err}</span></div>`; foot.innerHTML = ''; return; }
  if (!s.byC) { body.innerHTML = loadingBox(); foot.innerHTML = ''; return; }
  const rows = bulkRows(), done = rows.filter(r => s.sent.has(r.c.id)).length, next = rows.find(r => !s.sent.has(r.c.id));
  const canPhone = can.editCustomer(me());
  if (sub) sub.textContent = countAr(rows.length, 'زبون واحد عليه دين', 'زبونان عليهما دين', 'زبائن عليهم دين', 'زبوناً عليهم دين');
  const pct = rows.length ? Math.round(done / rows.length * 100) : 100;
  let h = `<div class="stack" style="gap:8px"><div style="display:flex;justify-content:space-between;gap:8px;font-size:14px"><b>أُرسل ${done} من ${rows.length}</b>${done ? '<button class="linkbtn" data-act="bulk-restart">البدء من جديد</button>' : ''}</div><div class="meter"><i style="width:${pct}%"></i></div></div>
    <p class="note">${ic('info')}<span>كل ضغطة تفتح واتساب على كشف حساب زبون جاهز. اضغط «إرسال» في واتساب، ثم عد إلى التطبيق للزبون التالي.${canPhone ? ' إذا لم يكن للزبون رقم، اكتب رقمه بجانب اسمه ليُحفظ معه.' : ''}</span></p>
    <div class="list">${rows.map(r => {
      const sent = s.sent.has(r.c.id), amts = ['IQD', 'USD'].filter(cur => r.b[cur] > 0).map(cur => amt(r.b[cur], cur, 'owe')).join('');
      const phoneIn = !r.c.phone && canPhone ? `<input class="input bulk-phone" data-cid="${r.c.id}" inputmode="tel" dir="ltr" placeholder="رقم الواتساب" value="${esc(s.phones[r.c.id] || '')}" aria-label="رقم واتساب ${esc(r.c.name)}">` : '';
      const noPhone = !bulkPhone(s, r.c) && !phoneIn ? '<span class="pill off">بدون رقم</span>' : '';
      return `<div class="bulk-row${sent ? ' sent' : ''}"><span class="main"><b>${esc(r.c.name)}</b><small>${r.c.note ? esc(r.c.note) : ''}${noPhone}</small><span class="bal">${amts}</span>${phoneIn}</span>
        <a class="btn ${sent ? 'btn-ghost' : 'btn-wa'} bulk-send" data-bulk="${r.c.id}" href="${esc(bulkHref(s, r))}" target="_blank" rel="noopener">${ic(sent ? 'check' : 'wa')}${sent ? 'أُرسل' : 'إرسال'}</a></div>`;
    }).join('')}</div>`;
  body.innerHTML = h;
  foot.innerHTML = next
    ? `<a class="btn btn-wa grow" data-bulk="${next.c.id}" href="${esc(bulkHref(s, next))}" target="_blank" rel="noopener">${ic('wa')}<span class="ell">إرسال إلى ${esc(next.c.name)}</span></a>`
    : `<button class="btn btn-ghost grow" data-act="close-sheet">${ic('check')}تم إرسال الكشف للجميع</button>`;
}
function bulkSent(cid){
  const s = sheetState; if (!s || s.kind !== 'bulk' || !s.byC) return;
  const c = cust(cid); if (!c) return;
  const typed = (s.phones[cid] || '').trim();
  if (typed && !c.phone && can.editCustomer(me()) && waPhone(typed)) editCustomer(cid, {phone: typed});
  s.sent.add(cid); bulkSave(s.sent);
  // let the tap open WhatsApp before the list redraws
  setTimeout(() => { if (sheetState === s) renderBulk(); }, 400);
}
function bulkTyped(input){
  const s = sheetState; if (!s || s.kind !== 'bulk' || !s.byC) return;
  const cid = input.dataset.cid; s.phones[cid] = input.value;
  const r = bulkRows().find(x => x.c.id === cid); if (!r) return;
  document.querySelectorAll(`a[data-bulk="${cid}"]`).forEach(a => { a.href = bulkHref(s, r); });
}

function openEntryForm(o){
  const c = cust(o.cid), u = me(), ed = o.edit || null, isStaff = u.role !== 'owner';
  sheetState = {kind: 'entry', cid: o.cid, edit: ed, type: ed ? ed.type : o.type, cur: ed ? ed.cur : lastCur(o.cid), err: ''};
  sheetState.due = ed ? (ed.due || null) : (sheetState.type === 'debt' ? addDays(todayISO(), 30) : null);
  openSheet(`${sheetHead('<span id="f-title"></span>', esc(c.name))}
    <form class="sheet-body" id="entry-form" novalidate>
      ${ed ? '' : '<div class="seg type" role="group" aria-label="نوع الحركة"><button type="button" data-act="f-type" data-v="debt">دين</button><button type="button" data-act="f-type" data-v="pay">تسديد</button></div>'}
      <div class="field"><label for="f-amount">المبلغ</label>
        <div class="amount-row"><input class="input amount" id="f-amount" inputmode="decimal" dir="ltr" autocomplete="off" placeholder="0" value="${ed ? fmtNum(ed.amount, ed.cur) : ''}">
        <div class="seg cur" role="group" aria-label="العملة"><button type="button" data-act="f-cur" data-v="IQD">د.ع</button><button type="button" data-act="f-cur" data-v="USD">$</button></div></div>
        <div class="hint" id="f-hint" aria-live="polite"></div></div>
      <div class="field"><label for="f-note" id="f-note-l">المادة</label><input class="input" id="f-note" autocomplete="off" value="${esc(ed ? ed.note : '')}"></div>
      <div class="two"><div class="field"><label for="f-date">التاريخ</label><input class="input" id="f-date" type="date" value="${ed ? ed.date : todayISO()}"></div>
        <div class="field" id="f-due-wrap"><label for="f-due">موعد التسديد</label><input class="input" id="f-due" type="date" value="${sheetState.due || ''}"></div></div>
      <div class="chips wrap" id="f-due-chips" role="group" aria-label="مواعيد سريعة"></div>
      <div id="f-warn" class="stack" style="gap:8px"></div>
      ${isStaff && !ed ? `<p class="note">${ic('clock')}<span>تُرسل إلى ${esc(ownerName())} للموافقة عليها، ثم تُحتسب على الزبون.</span></p>` : ''}
    </form>
    <div class="sheet-foot"><button class="btn btn-primary grow" data-act="f-save">${isStaff && !ed ? 'إرسال للموافقة' : 'حفظ'}</button></div>`,
    () => { formSync(); const a = $('#f-amount'); if (a && !ed) a.focus({preventScroll: true}); });
}
function formSync(){
  const st2 = sheetState; if (!st2 || st2.kind !== 'entry') return;
  const t = $('#f-title');
  if (t) t.textContent = st2.edit ? `تعديل الوصل ${noTag(st2.edit.no)}` : (st2.type === 'debt' ? 'دين جديد' : 'تسديد');
  document.querySelectorAll('[data-act="f-type"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === st2.type)));
  document.querySelectorAll('[data-act="f-cur"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === st2.cur)));
  const isDebt = st2.type === 'debt';
  $('#f-note-l').textContent = isDebt ? 'المادة' : 'ملاحظة';
  $('#f-note').placeholder = isDebt ? 'مثلاً: 2 كارتون صبغة' : 'مثلاً: نقد، أو حوالة';
  $('#f-due-wrap').hidden = !isDebt;
  const chips = $('#f-due-chips'); chips.hidden = !isDebt;
  if (isDebt) {
    const base = $('#f-date').value || todayISO();
    chips.innerHTML = [[7, 'بعد أسبوع'], [14, 'بعد أسبوعين'], [30, 'بعد شهر'], [0, 'بدون موعد']].map(([n, l]) =>
      `<button type="button" class="chip" data-act="f-due" data-d="${n}" aria-pressed="${n ? st2.due === addDays(base, n) : !st2.due}">${l}</button>`).join('');
  }
  const amount = parseAmount($('#f-amount').value);
  $('#f-hint').textContent = amount > 0 ? amountWords(amount, st2.cur) : '';
  const warns = [];
  if (amount > 0 && isDebt) {
    const add = st2.edit && st2.edit.status === 'approved' && st2.edit.cur === st2.cur ? amount - st2.edit.amount : amount;
    const lc = limitCheck(st2.cid, st2.cur, add, st2.edit ? st2.edit.id : null);
    if (lc) warns.push(`<div class="warnbox">${ic('alert')}<span>سيصبح رصيد الزبون بعد هذا الدين ${amtText(lc.projected, lc.cur)}، متجاوزاً سقفه (${amtText(lc.lim, lc.cur)}) بمقدار ${amtText(lc.over, lc.cur)}.</span></div>`);
  }
  if (amount > 0 && !isDebt && !st2.edit) {
    const b = bal(st2.cid)[st2.cur];
    if (amount > b) warns.push(`<div class="warnbox soft">${ic('info')}<span>${b > 0 ? `المبلغ أكبر من الرصيد (${amtText(b, st2.cur)}).` : `لا يوجد رصيد مستحق عليه بال${CUR_WORD[st2.cur]}.`} سيصبح للزبون رصيد لدينا.</span></div>`);
  }
  if (st2.err) warns.unshift(`<div class="warnbox">${ic('alert')}<span>${st2.err}</span></div>`);
  $('#f-warn').innerHTML = warns.join('');
}
function formatAmountInput(el, cur){
  let raw = toLatin(el.value).replace(/٫/g, '.').replace(/[^\d.]/g, '');
  if (cur === 'IQD') raw = raw.replace(/\./g, '');
  else { const i = raw.indexOf('.'); if (i >= 0) raw = raw.slice(0, i + 1) + raw.slice(i + 1).replace(/\./g, '').slice(0, 2); }
  const parts = raw.split('.'), ip = parts[0].replace(/^0+(?=\d)/, '');
  const intFmt = ip ? Number(ip).toLocaleString('en-US') : (parts.length > 1 ? '0' : '');
  el.value = parts.length > 1 ? `${intFmt}.${parts[1]}` : intFmt;
}
function saveEntryForm(){
  const s = sheetState; if (!s || s.kind !== 'entry') return;
  s.err = '';
  let amount = parseAmount($('#f-amount').value);
  const date = $('#f-date').value || todayISO();
  const due = s.type === 'debt' ? ($('#f-due').value || null) : null;
  if (!(amount > 0)) { s.err = 'أدخل المبلغ.'; formSync(); $('#f-amount').focus(); return; }
  if (s.cur === 'IQD') amount = Math.round(amount); else amount = r2(amount);
  if (due && due < date) { s.err = 'يجب أن يكون موعد التسديد بعد تاريخ الدين.'; formSync(); return; }
  const note = $('#f-note').value.trim();
  if (s.edit) {
    const fresh = ent(s.edit.id) || s.edit;
    const changed = editEntry(fresh, {amount, cur: s.cur, note, date, due});
    closeSheet(); render();
    toast(changed ? 'تم حفظ التعديل وتسجيله في السجل' : 'لا يوجد تغيير');
    return;
  }
  const before = bal(s.cid);
  const e = addEntry({cid: s.cid, type: s.type, amount, cur: s.cur, note, date, due});
  if (e.status === 'approved') { const [t, m] = messageFor(e, withEffect(before, e)); render(); openMessage(t, e.cid, m); }
  else { closeSheet(); render(); toast(`أُرسلت إلى ${ownerName()} للموافقة`); }
}
function openEntryDetail(id){
  const e = ent(id); if (!e) return;
  const u = me(), B = bookOf(e), inv = isInvoice(e), label = entryLabel(e);
  const rows = [
    ['النوع', `<span class="tl ${inv ? 'debt' : 'pay'}" style="font-size:14px">${label}</span>`],
    ['المبلغ', `<span class="vals">${amt(e.amount, e.cur, inv ? 'owe' : 'cred')}<span class="words">${amountWords(e.amount, e.cur)}</span></span>`, true]
  ];
  if (B && B.invNo && inv && !e.opening) rows.push(['رقم القائمة', e.invNo ? `<span dir="auto">${esc(e.invNo)}</span>` : '—']);
  rows.push([e.adjust ? 'السبب' : inv ? (B ? B.t.invNote : 'المادة') : 'ملاحظة', e.note ? esc(e.note) : '—'], ['التاريخ', fmtDate(e.date, true)]);
  if (inv && !e.adjust) rows.push(['موعد التسديد', e.due ? fmtDate(e.due, true) : 'بدون موعد']);
  rows.push(['رقم الوصل', `<span dir="ltr">${noTag(e.no)}</span>`], ['الحالة', `<span class="pill ${e.status === 'approved' ? 'ok' : e.status === 'pending' ? 'wait' : e.status === 'rejected' ? 'late' : 'off'}">${STATUS[e.status] || ''}</span>`]);
  const trail = [{t: e.at, i: 'plus', c: 'create', x: `سجّلها ${esc(uname(e.by))}${e.approvedBy && e.approvedBy === e.by ? '، واحتُسبت مباشرة' : ''}`}];
  for (const edt of (e.edits || [])) trail.push({t: edt.at, i: 'edit', c: 'edit', x: `عدّلها ${esc(uname(edt.by))}: ${esc(changesText(edt.changes, e.cur))}`});
  if (e.approvedBy && e.approvedBy !== e.by) trail.push({t: e.approvedAt, i: 'check', c: 'approve', x: `وافق عليها ${esc(uname(e.approvedBy))}`});
  if (e.rejectedAt) trail.push({t: e.rejectedAt, i: 'x', c: 'reject', x: `رفضها ${esc(uname(e.rejectedBy))}${e.reason ? `: ${esc(e.reason)}` : ''}`});
  if (e.deletedAt) trail.push({t: e.deletedAt, i: 'trash', c: 'delete', x: `حذفها ${esc(uname(e.deletedBy))}`});
  if (e.restoredAt) trail.push({t: e.restoredAt, i: 'undo', c: 'restore', x: `استعادها ${esc(uname(e.restoredBy))}`});
  trail.sort((a, b) => a.t - b.t);
  const btns = [];
  if (can.approve(u) && e.status === 'pending') { if (!accountGone(e)) btns.push(`<button class="btn btn-primary grow" data-act="approve" data-id="${e.id}">${ic('check')}قبول</button>`); btns.push(`<button class="btn btn-ghost danger grow" data-act="reject" data-id="${e.id}">${ic('x')}رفض</button>`); }
  if (can.editEntry(u, e)) btns.push(`<button class="btn btn-ghost grow" data-act="edit-entry" data-id="${e.id}">${ic('edit')}تعديل</button>`);
  if (!B && !e.adjust && can.message(u) && e.status === 'approved') btns.push(`<button class="btn btn-ghost grow" data-act="resend" data-id="${e.id}">${ic('wa')}رسالة</button>`);
  if (can.deleteEntry(u, e)) btns.push(`<button class="btn btn-ghost danger" data-act="del-entry" data-id="${e.id}" aria-label="حذف">${ic('trash')}</button>`);
  if (e.status === 'deleted' && u.role === 'owner') btns.push(`<button class="btn btn-ghost grow" data-act="restore" data-id="${e.id}" data-b="${B ? B.id : ''}">${ic('undo')}استعادة</button>`);
  openSheet(`${sheetHead(`${label} <span dir="ltr">${noTag(e.no)}</span>`, esc(partyName(e)))}
    <div class="sheet-body"><div>${rows.map(([k, v, raw]) => `<div class="kv"><span>${k}</span>${raw ? v : `<span>${v}</span>`}</div>`).join('')}</div>
    <div class="stack" style="gap:6px"><span class="lbl">مراحل الحركة</span><div class="trail">${trail.map(s => `<div class="ev"><span class="ev-ic ${s.c}">${ic(s.i)}</span><div class="ev-body"><p>${s.x}</p><small>${fmtStamp(s.t)}</small></div></div>`).join('')}</div></div></div>
    ${btns.length ? `<div class="sheet-foot">${btns.join('')}</div>` : ''}`);
}
function openReject(id){
  const e = ent(id), B = bookOf(e), who = B ? B.t.who : 'الزبون';
  sheetState = {kind: 'reject', id};
  const reasons = B ? B.t.reasons : ['المبلغ غير صحيح', 'الزبون غير صحيح', 'مكررة', 'لم نستلم المبلغ'];
  openSheet(`${sheetHead('رفض الحركة', `${esc(partyName(e))} · ${entryLabel(e)} ${amtText(e.amount, e.cur)}`)}
    <form class="sheet-body" id="reject-form" novalidate>
      <div class="chips wrap" role="group" aria-label="أسباب جاهزة">${reasons.map(r => `<button type="button" class="chip" data-act="reason" data-v="${esc(r)}">${esc(r)}</button>`).join('')}</div>
      <div class="field"><label for="r-reason">سبب الرفض</label><textarea class="input" id="r-reason" placeholder="اكتب السبب ليعرف ${esc(uname(e.by))} ما يجب تصحيحه"></textarea></div>
      <p class="note">${ic('info')}<span>لن تُحتسب الحركة على ${who}، وسيرى ${esc(uname(e.by))} السبب في صفحة طلباته.</span></p>
    </form>
    <div class="sheet-foot"><button class="btn btn-danger grow" data-act="do-reject" data-id="${id}">${ic('x')}رفض</button></div>`);
}
function openDelete(id){
  const e = ent(id), name = esc(partyName(e));
  openSheet(`${sheetHead(`حذف الوصل <span dir="ltr">${noTag(e.no)}</span>؟`, name)}
    <div class="sheet-body"><p class="lead" style="color:var(--ink)">${entryLabel(e)} ${amtText(e.amount, e.cur)}${e.note ? ` (${esc(e.note)})` : ''} سيُزال من حساب ${name} ولن يُحتسب، ويبقى في سجل الحركات ويمكنك استعادته.</p></div>
    <div class="sheet-foot"><button class="btn btn-danger grow" data-act="confirm-del" data-id="${id}">${ic('trash')}حذف</button><button class="btn btn-ghost grow" data-act="close-sheet">إلغاء</button></div>`);
}
/* «تعديل الرصيد»: the owner types the right balance; the difference is recorded as a «تسوية رصيد», so the statement
   still adds up and the log says who changed it, from what and to what */
const adjTarget = (v, cur) => !(v >= 0) ? null : cur === 'IQD' ? Math.round(v) : r2(v);
function openAdjust(cid){
  const c = cust(cid), b = bal(cid);
  sheetState = {kind: 'adjust', cid, cur: !b.IQD && b.USD ? 'USD' : 'IQD', err: ''};
  openSheet(`${sheetHead('تعديل الرصيد', esc(c.name))}
    <form class="sheet-body" id="adjust-form" novalidate>
      <div id="a-now"></div>
      <div class="field"><label for="a-amount">الرصيد الصحيح</label>
        <div class="amount-row"><input class="input amount" id="a-amount" inputmode="decimal" dir="ltr" autocomplete="off" placeholder="0">
        <div class="seg cur" role="group" aria-label="العملة"><button type="button" data-act="a-cur" data-v="IQD">د.ع</button><button type="button" data-act="a-cur" data-v="USD">$</button></div></div>
        <div class="hint" id="a-hint" aria-live="polite"></div></div>
      <div class="field"><label for="a-note">سبب التعديل (اختياري)</label><input class="input" id="a-note" autocomplete="off" placeholder="مثلاً: تصحيح خطأ في الإدخال"></div>
      <div id="a-warn" class="stack" style="gap:8px" aria-live="polite"></div>
      <p class="note">${ic('info')}<span>لن تُرسل رسالة إلى الزبون، ولا تدخل التسوية في تقارير اليوم والشهر.</span></p>
    </form>
    <div class="sheet-foot"><button class="btn btn-primary grow" id="a-go" data-act="a-save">حفظ الرصيد</button></div>`,
    () => { adjustFill(); const a = $('#a-amount'); a.focus({preventScroll: true}); a.select(); });
}
// Entries waiting for approval would land on top of a balance typed with or without them in mind, and approving them
// later would count them twice or not at all, so the balance is set only once nothing of this customer is waiting.
const adjWaiting = s => pend(s.cid, custList(s.cid)).n;
const ADJ_WAIT = 'لهذا الزبون حركات بانتظار موافقتك. وافق عليها أو ارفضها أولاً، ثم عدّل الرصيد.';
// the field starts at the current balance of the chosen currency, ready to be typed over
function adjustFill(){
  const s = sheetState; if (!s || s.kind !== 'adjust') return;
  const v = bal(s.cid)[s.cur];
  $('#a-amount').value = v > 0 ? fmtNum(v, s.cur) : '';
  adjustSync();
}
function adjustSync(){
  const s = sheetState; if (!s || s.kind !== 'adjust') return;
  document.querySelectorAll('[data-act="a-cur"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === s.cur)));
  const now = bal(s.cid)[s.cur], v = parseAmount($('#a-amount').value), target = adjTarget(v, s.cur);
  $('#a-hint').textContent = v > 0 ? amountWords(v, s.cur) : '';
  $('#a-now').innerHTML = `<div class="kv"><span>الرصيد الحالي</span><b>${now ? balText(now, s.cur) : 'مسدد'}</b></div>`;
  const out = [], waiting = adjWaiting(s), go = $('#a-go');
  if (go) go.disabled = !!waiting;
  if (waiting) { $('#a-warn').innerHTML = `<div class="warnbox">${ic('alert')}<span>${ADJ_WAIT}</span></div>`; return; }
  if (s.err) out.push(`<div class="warnbox">${ic('alert')}<span>${s.err}</span></div>`);
  const d = target === null ? 0 : r2(target - now);
  if (d) out.push(`<p class="note">${ic('doc')}<span>سيُسجَّل في كشف الحساب: ${adjLabel(d > 0 ? 'debt' : 'pay')} بمبلغ ${amtText(Math.abs(d), s.cur)}.</span></p>`);
  $('#a-warn').innerHTML = out.join('');
}
function saveAdjust(){
  const s = sheetState; if (!s || s.kind !== 'adjust') return;
  if (adjWaiting(s)) { adjustSync(); return; }
  const target = adjTarget(parseAmount($('#a-amount').value), s.cur);
  const fail = msg => { s.err = msg; adjustSync(); $('#a-amount').focus(); };
  if (target === null) { fail('أدخل الرصيد الصحيح.'); return; }
  const now = bal(s.cid)[s.cur], d = r2(target - now);
  if (!d) { fail('الرصيد المُدخل مطابق للرصيد الحالي.'); return; }
  addEntry({cid: s.cid, type: d > 0 ? 'debt' : 'pay', amount: Math.abs(d), cur: s.cur, note: $('#a-note').value.trim(), date: todayISO(), due: null, adjust: true, from: now, to: target});
  closeSheet(); render();
  toast(`تم تعديل الرصيد إلى ${balText(target, s.cur)}`);
}

/* Removing an account (owner only): a customer, a company or a private account leaves every list, total and report
   together with its entries. Nothing is erased (the rules forbid it): one timestamp marks the account and those entries,
   so «تراجع» or the log line that removed them brings back exactly them, and not entries deleted one by one before. */
const ACCOUNT = {
  cust: {id: 'cust', col: 'customers', ecol: 'entries', key: 'cid', nameKey: 'cname', ev: 'customer', view: 'customer', tab: 'customers',
    get: id => cust(id), list: id => custList(id), bal: id => bal(id), waiting: (id, list) => pend(id, list).n,
    money: (v, cur) => balText(v, cur), sum: list => { const s = summarize(list); return {bal: s.bal, due: s.due}; }, reset: {due: null},
    t: {title: n => `حذف الزبون ${n}؟`, removed: n => `تم حذف الزبون ${n}`, back: n => `استُعيد الزبون ${n}`, withEntries: 'مع حركاته',
      lead: 'سيُحذف الزبون مع جميع حركاته من القوائم والمجاميع والتقارير، ولن تُرسل إليه أي رسالة.',
      note: 'يبقى الحذف مسجّلاً في سجل الحركات، ويمكنك استعادة الزبون مع حركاته من هناك.',
      waiting: 'لهذا الزبون حركات بانتظار موافقتك. وافق عليها أو ارفضها أولاً، ثم احذف الزبون.', btn: 'حذف الزبون',
      offline: 'يتطلب حذف الزبون اتصالاً بالإنترنت.', offlineBack: 'تتطلب استعادة الزبون اتصالاً بالإنترنت', gone: 'تم حذف هذا الزبون من الدفتر.',
      late: 'هذا الزبون محذوف من الدفتر. استعده من سجل الحركات قبل الموافقة، أو ارفض الحركة.', away: 'هذه الحركة لزبون محذوف، وتعود معه عند استعادته من سجل الحركات',
      already: 'هذا الزبون موجود في القائمة أصلاً'}}
};
for (const B of BOOKS) ACCOUNT[B.id] = {id: B.id, col: B.col, ecol: B.ecol, key: B.key, nameKey: B.nameKey, ev: B.id, view: B.view, tab: B.tab,
  get: id => party(B, id), list: id => bList(B, id), bal: id => bBal(B, id), waiting: (id, list) => bPendList(B, id, list).length,
  money: (v, cur) => bRunText(B, v, cur), sum: list => { const s = bSummarize(list); return {bal: s.bal, dueIn: s.dueIn, dueOut: s.dueOut}; },
  reset: {dueIn: null, dueOut: null}, t: B.t.rm};
function accountOf(e){ const B = bookOf(e); return B ? ACCOUNT[B.id] : ACCOUNT.cust; }
function openRemoveAccount(A, id){
  const c = A.get(id); if (!c || c.archived) return;
  sheetState = {kind: 'rm-acc', a: A.id, id, busy: false, err: ''};
  openSheet(`${sheetHead(A.t.title(esc(c.name)), esc(c.note || ''))}<div class="sheet-body" id="rc-body"></div><div class="sheet-foot" id="rc-foot"></div>`, renderRemoveAccount);
}
function renderRemoveAccount(){
  const s = sheetState; if (!s || s.kind !== 'rm-acc') return;
  const A = ACCOUNT[s.a], body = $('#rc-body'), foot = $('#rc-foot'); if (!body || !foot) return;
  const list = A.list(s.id), b = A.bal(s.id), waiting = A.waiting(s.id, list);
  const lines = ['IQD', 'USD'].filter(cur => b[cur]).map(cur => `<span>${A.money(b[cur], cur)}</span>`);
  body.innerHTML = `<div>
      <div class="kv"><span>الرصيد</span><span class="vals">${lines.length ? lines.join('') : '<span>مسدد بالكامل</span>'}</span></div>
      ${list ? `<div class="kv"><span>الحركات</span><b>${list.filter(e => e.status !== 'deleted').length}</b></div>` : ''}</div>
    ${waiting ? `<div class="warnbox">${ic('alert')}<span>${A.t.waiting}</span></div>`
      : `<p class="lead" style="color:var(--ink)">${A.t.lead}</p>
    <p class="note">${ic('info')}<span>${A.t.note}</span></p>`}
    ${s.err ? `<div class="warnbox">${ic('alert')}<span>${s.err}</span></div>` : ''}`;
  foot.innerHTML = `<button class="btn btn-danger grow" id="rc-go" data-act="rm-cust-go" ${waiting || s.busy ? 'disabled' : ''}>${ic('trash')}${s.busy ? 'جاري الحذف…' : A.t.btn}</button><button class="btn btn-ghost grow" data-act="close-sheet" ${s.busy ? 'disabled' : ''}>إلغاء</button>`;
}
async function runRemoveAccount(){
  const s = sheetState; if (!s || s.kind !== 'rm-acc' || s.busy) return;
  const A = ACCOUNT[s.a], c = A.get(s.id); if (!c) return;
  if (!navigator.onLine) { s.err = A.t.offline; renderRemoveAccount(); return; }
  Object.assign(s, {busy: true, err: ''}); renderRemoveAccount();
  const m = me();
  st.inflight++;
  try {
    const snap = await getDocsFromServer(query(col(A.ecol), where(A.key, '==', s.id)));
    const list = []; snap.forEach(d => list.push(Object.assign({id: d.id}, d.data())));
    if (list.some(e => e.status === 'pending')) {
      s.busy = false; s.err = A.t.waiting;
      if (sheetState === s) renderRemoveAccount();
      return;
    }
    const live = list.filter(e => e.status !== 'deleted'), fresh = A.get(s.id) || c;
    // a retry after a broken connection finishes the same removal, under the same mark
    const at = fresh.archived ? fresh.archivedAt : Date.now();
    if (!fresh.archived) {
      const b = writeBatch(fs);
      b.update(ref(A.col, s.id), Object.assign({archived: true, archivedAt: at, archivedBy: m.id, bal: {IQD: 0, USD: 0}}, A.reset));
      b.set(doc(col('log')), Object.assign(logOf(`${A.ev}_remove`, null), {[A.key]: s.id, [A.nameKey]: c.name, archivedAt: at, entries: live.length, bal: A.sum(list).bal}));
      await b.commit();
    }
    // five documents per request keeps the security rules' document reads under Firestore's per-request limit
    for (let i = 0; i < live.length; i += 5) {
      const b = writeBatch(fs);
      for (const e of live.slice(i, i + 5)) b.update(ref(A.ecol, e.id), {status: 'deleted', prevStatus: e.status, deletedBy: m.id, deletedAt: at});
      await b.commit();
    }
    closeSheet();
    go({tab: A.tab, view: null});
    toast(A.t.removed(c.name), {act: 'restore-cust', a: A.id, id: s.id, label: 'تراجع'});
  } catch (err) {
    console.warn(err);
    s.busy = false;
    s.err = `توقف الحذف قبل اكتماله. اضغط «${A.t.btn}» مرة أخرى لإكماله.`;
    if (sheetState === s) renderRemoveAccount();
    toastErr(err);
  } finally { st.inflight--; }
}
async function restoreAccount(A, id){
  const c = A.get(id);
  if (!c || !c.archived) { toast(A.t.already); return; }
  if (!navigator.onLine) { toast(A.t.offlineBack); return; }
  $('#toast-root').innerHTML = '';
  const m = me(), now = Date.now();
  st.inflight++;
  try {
    const snap = await getDocsFromServer(query(col(A.ecol), where(A.key, '==', id)));
    const list = []; snap.forEach(d => list.push(Object.assign({id: d.id}, d.data())));
    const back = list.filter(e => e.status === 'deleted' && e.deletedAt === c.archivedAt && !e.resetAt);
    for (let i = 0; i < back.length; i += 5) {
      const b = writeBatch(fs);
      for (const e of back.slice(i, i + 5)) b.update(ref(A.ecol, e.id), {status: e.prevStatus || 'approved', restoredBy: m.id, restoredAt: now});
      await b.commit();
    }
    for (const e of back) e.status = e.prevStatus || 'approved';
    const b = writeBatch(fs);
    b.update(ref(A.col, id), Object.assign({archived: false, restoredAt: now, restoredBy: m.id}, A.sum(list)));
    b.set(doc(col('log')), Object.assign(logOf(`${A.ev}_restore`, null), {[A.key]: id, [A.nameKey]: c.name, entries: back.length}));
    await b.commit();
    toast(back.length ? `${A.t.back(c.name)} ${A.t.withEntries}` : A.t.back(c.name));
  } catch (err) { toastErr(err); } finally { st.inflight--; }
}
function openCustomerForm(cid, presetName){
  const c = cid ? cust(cid) : null, u = me();
  sheetState = {kind: 'cust', cid: cid || null, openCur: 'IQD', dupOk: false};
  const limitF = can.setLimit(u) ? `<div class="field"><span class="lbl">سقف الدين (اختياري)</span><div class="two">
      <input class="input" id="c-lim-iqd" inputmode="numeric" dir="ltr" placeholder="بالدينار" aria-label="السقف بالدينار" data-money="IQD" value="${c && c.limitIQD ? fmtNum(c.limitIQD, 'IQD') : ''}">
      <input class="input" id="c-lim-usd" inputmode="decimal" dir="ltr" placeholder="بالدولار" aria-label="السقف بالدولار" data-money="USD" value="${c && c.limitUSD ? fmtNum(c.limitUSD, 'USD') : ''}"></div>
      <span class="note">${ic('info')}<span>إذا تجاوز دين جديد السقف، سيظهر لك تنبيه قبل الموافقة.</span></span></div>` : '';
  const opening = c ? '' : `<div class="field"><label for="c-open">رصيد سابق من الدفتر الورقي (اختياري)</label>
      <div class="amount-row"><input class="input amount" id="c-open" inputmode="decimal" dir="ltr" autocomplete="off" placeholder="0" style="font-size:22px">
      <div class="seg cur" role="group" aria-label="عملة الرصيد السابق"><button type="button" data-act="c-cur" data-v="IQD" aria-pressed="true">د.ع</button><button type="button" data-act="c-cur" data-v="USD" aria-pressed="false">$</button></div></div>
      <span class="note">${ic('info')}<span>يُسجَّل كحركة واحدة باسم «رصيد سابق من الدفتر»${u.role === 'owner' ? '' : `، وينتظر موافقة ${esc(ownerName())}`}.</span></span></div>`;
  openSheet(`${sheetHead(c ? 'تعديل الزبون' : 'زبون جديد', c ? esc(c.name) : '')}
    <form class="sheet-body" id="cust-form" novalidate>
      <div class="field"><label for="c-name">الاسم</label><input class="input" id="c-name" autocomplete="off" placeholder="اسم الزبون أو المحل" value="${esc(c ? c.name : (presetName || ''))}"></div>
      <div class="two"><div class="field"><label for="c-phone">رقم الواتساب</label><input class="input" id="c-phone" dir="ltr" inputmode="tel" placeholder="07XX XXX XXXX" value="${esc(c ? c.phone : '')}"></div>
        <div class="field"><label for="c-note">المنطقة</label><input class="input" id="c-note" autocomplete="off" placeholder="مثلاً: الكرادة" value="${esc(c ? c.note : '')}"></div></div>
      ${limitF}${opening}<div id="c-warn"></div>
    </form>
    <div class="sheet-foot"><button class="btn btn-primary grow" data-act="c-save">${c ? 'حفظ' : 'إضافة'}</button></div>`,
    () => { if (!c) $('#c-name').focus({preventScroll: true}); });
}
function saveCustomerForm(){
  const s = sheetState, u = me();
  const name = $('#c-name').value.trim().replace(/\s+/g, ' ');
  const warn = msg => { $('#c-warn').innerHTML = `<div class="warnbox">${ic('alert')}<span>${msg}</span></div>`; };
  if (!name) { warn('أدخل اسم الزبون.'); $('#c-name').focus(); return; }
  const patch = {name, phone: $('#c-phone').value.trim(), note: $('#c-note').value.trim()};
  if (can.setLimit(u)) {
    const li = parseAmount($('#c-lim-iqd').value), lu = parseAmount($('#c-lim-usd').value);
    patch.limitIQD = li > 0 ? Math.round(li) : 0; patch.limitUSD = lu > 0 ? r2(lu) : 0;
  }
  if (s.cid) { const ch = editCustomer(s.cid, patch); closeSheet(); render(); toast(ch ? 'تم حفظ بيانات الزبون' : 'لا يوجد تغيير'); return; }
  const dup = st.customers.find(x => norm(x.name) === norm(name));
  if (dup && !s.dupOk) { s.dupOk = true; warn(`يوجد زبون بالاسم نفسه (${esc(dup.name)}). إذا كان زبوناً آخر، اضغط «إضافة» مرة أخرى.`); return; }
  let open = parseAmount($('#c-open').value);
  open = open > 0 ? (s.openCur === 'IQD' ? Math.round(open) : r2(open)) : 0;
  const c = addCustomer(patch, open ? {amount: open, cur: s.openCur} : null);
  closeSheet(); ui.q = '';
  go({view: {type: 'customer', id: c.id}});
  toast(open && u.role !== 'owner' ? `تمت إضافة الزبون، والرصيد السابق بانتظار موافقة ${ownerName()}` : 'تمت إضافة الزبون');
}
/* an entry in a two-way book: a company's invoice or payment, a private loan or payment */
function openBookEntryForm(B, o){
  const c = party(B, o.id), u = me(), ed = o.edit || null, isStaff = u.role !== 'owner';
  const type = ed ? ed.type : o.type;
  sheetState = {kind: 'co-entry', b: B.id, pid: o.id, edit: ed, type, cur: ed ? ed.cur : bLastCur(B, o.id), err: ''};
  sheetState.due = ed ? (ed.due || null) : (B.types[type].inv ? addDays(todayISO(), 30) : null);
  openSheet(`${sheetHead('<span id="g-title"></span>', esc(c.name))}
    <form class="sheet-body" id="co-entry-form" novalidate>
      ${ed ? '' : `<div class="seg quad" role="group" aria-label="نوع الحركة">${B.order.map(k => `<button type="button" data-act="g-type" data-v="${k}" class="${B.types[k].inv ? 'inv' : 'pay'}">${B.types[k].l}</button>`).join('')}</div>`}
      <div class="field"><label for="g-amount">المبلغ</label>
        <div class="amount-row"><input class="input amount" id="g-amount" inputmode="decimal" dir="ltr" autocomplete="off" placeholder="0" value="${ed ? fmtNum(ed.amount, ed.cur) : ''}">
        <div class="seg cur" role="group" aria-label="العملة"><button type="button" data-act="g-cur" data-v="IQD">د.ع</button><button type="button" data-act="g-cur" data-v="USD">$</button></div></div>
        <div class="hint" id="g-hint" aria-live="polite"></div></div>
      ${B.invNo ? `<div class="field" id="g-inv-wrap"><label for="g-inv">رقم القائمة</label><input class="input" id="g-inv" dir="auto" autocomplete="off" placeholder="الرقم المكتوب على القائمة" value="${esc(ed ? ed.invNo || '' : '')}"></div>` : ''}
      <div class="field"><label for="g-note" id="g-note-l">المادة</label><input class="input" id="g-note" autocomplete="off" value="${esc(ed ? ed.note : '')}"></div>
      <div class="two"><div class="field"><label for="g-date">التاريخ</label><input class="input" id="g-date" type="date" value="${ed ? ed.date : todayISO()}"></div>
        <div class="field" id="g-due-wrap"><label for="g-due">موعد التسديد</label><input class="input" id="g-due" type="date" value="${sheetState.due || ''}"></div></div>
      <div class="chips wrap" id="g-due-chips" role="group" aria-label="مواعيد سريعة"></div>
      <div id="g-warn" class="stack" style="gap:8px"></div>
      ${isStaff && !ed ? `<p class="note">${ic('clock')}<span>تُرسل إلى ${esc(ownerName())} للموافقة عليها، ثم تُحتسب على ${B.t.who}.</span></p>` : ''}
    </form>
    <div class="sheet-foot"><button class="btn btn-primary grow" data-act="g-save">${isStaff && !ed ? 'إرسال للموافقة' : 'حفظ'}</button></div>`,
    () => { bFormSync(); const a = $('#g-amount'); if (a && !ed) a.focus({preventScroll: true}); });
}
function bFormSync(){
  const s = sheetState; if (!s || s.kind !== 'co-entry') return;
  const B = BOOK[s.b], T = B.types[s.type];
  $('#g-title').textContent = s.edit ? `تعديل الوصل ${noTag(s.edit.no)}` : T.l;
  document.querySelectorAll('[data-act="g-type"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === s.type)));
  document.querySelectorAll('[data-act="g-cur"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === s.cur)));
  const iw = $('#g-inv-wrap'); if (iw) iw.hidden = !T.inv;
  $('#g-note-l').textContent = T.inv ? B.t.invNote : 'ملاحظة';
  $('#g-note').placeholder = T.inv ? B.t.invNotePh : 'مثلاً: نقد، أو حوالة';
  $('#g-due-wrap').hidden = !T.inv;
  const chips = $('#g-due-chips'); chips.hidden = !T.inv;
  if (T.inv) {
    const base = $('#g-date').value || todayISO();
    chips.innerHTML = [[7, 'بعد أسبوع'], [14, 'بعد أسبوعين'], [30, 'بعد شهر'], [0, 'بدون موعد']].map(([n, l]) =>
      `<button type="button" class="chip" data-act="g-due" data-d="${n}" aria-pressed="${n ? s.due === addDays(base, n) : !s.due}">${l}</button>`).join('');
  }
  const amount = parseAmount($('#g-amount').value);
  $('#g-hint').textContent = amount > 0 ? amountWords(amount, s.cur) : '';
  let w = '';
  if (s.err) w = `<div class="warnbox">${ic('alert')}<span>${s.err}</span></div>`;
  else if (amount > 0 && !s.edit) {
    // what the account becomes in this currency (a staff member's entry counts only after approval)
    const after = r2(bBal(B, s.pid)[s.cur] + T.sign * (s.cur === 'IQD' ? Math.round(amount) : r2(amount)));
    w = `<p class="note">${ic('info')}<span>سيصبح الحساب: ${bRunText(B, after, s.cur)}${me().role === 'owner' ? '' : `، بعد موافقة ${esc(ownerName())}`}</span></p>`;
  }
  $('#g-warn').innerHTML = w;
}
function saveBookEntryForm(){
  const s = sheetState; if (!s || s.kind !== 'co-entry') return;
  s.err = '';
  const B = BOOK[s.b], T = B.types[s.type];
  let amount = parseAmount($('#g-amount').value);
  const date = $('#g-date').value || todayISO();
  const due = T.inv ? ($('#g-due').value || null) : null;
  if (!(amount > 0)) { s.err = 'أدخل المبلغ.'; bFormSync(); $('#g-amount').focus(); return; }
  amount = s.cur === 'IQD' ? Math.round(amount) : r2(amount);
  if (due && due < date) { s.err = B.t.dueAfter; bFormSync(); return; }
  const note = $('#g-note').value.trim(), invNo = B.invNo && T.inv ? $('#g-inv').value.trim() : '';
  if (s.edit) {
    const fresh = ent(s.edit.id) || s.edit;
    const changed = editEntry(fresh, Object.assign({amount, cur: s.cur, note, date, due}, B.invNo ? {invNo} : null));
    closeSheet(); render();
    toast(changed ? 'تم حفظ التعديل وتسجيله في السجل' : 'لا يوجد تغيير');
    return;
  }
  const before = bBal(B, s.pid)[s.cur];
  const e = addBookEntry(B, {id: s.pid, type: s.type, amount, cur: s.cur, note, invNo, date, due});
  closeSheet(); render();
  toast(e.status === 'approved' ? `تم الحفظ. الرصيد: ${bRunText(B, r2(before + bEffect(e)), s.cur)}` : `أُرسلت إلى ${ownerName()} للموافقة`);
}
function openPartyForm(B, id, presetName){
  const c = id ? party(B, id) : null, u = me();
  sheetState = {kind: 'co', b: B.id, id: id || null, openCur: 'IQD', openDir: 0, dupOk: false};
  const opening = c ? '' : `<div class="field"><label for="k-open">الرصيد السابق (اختياري)</label>
      <div class="seg dir" role="group" aria-label="اتجاه الرصيد"><button type="button" data-act="k-dir" data-v="-1" aria-pressed="false">${B.t.out}</button><button type="button" data-act="k-dir" data-v="1" aria-pressed="false">${B.t.in}</button></div>
      <div class="amount-row"><input class="input amount" id="k-open" inputmode="decimal" dir="ltr" autocomplete="off" placeholder="0" style="font-size:22px">
      <div class="seg cur" role="group" aria-label="عملة الرصيد السابق"><button type="button" data-act="k-cur" data-v="IQD" aria-pressed="true">د.ع</button><button type="button" data-act="k-cur" data-v="USD" aria-pressed="false">$</button></div></div>
      <span class="note">${ic('info')}<span>يُسجَّل كحركة واحدة باسم «رصيد سابق»${u.role === 'owner' ? '' : `، وينتظر موافقة ${esc(ownerName())}`}.</span></span></div>`;
  openSheet(`${sheetHead(c ? B.t.formEdit : B.t.formNew, c ? esc(c.name) : '')}
    <form class="sheet-body" id="co-form" novalidate>
      <div class="field"><label for="k-name">${B.t.nameL}</label><input class="input" id="k-name" autocomplete="off" placeholder="${B.t.namePh}" value="${esc(c ? c.name : (presetName || ''))}"></div>
      <div class="two"><div class="field"><label for="k-phone">رقم الهاتف</label><input class="input" id="k-phone" dir="ltr" inputmode="tel" placeholder="07XX XXX XXXX" value="${esc(c ? c.phone : '')}"></div>
        <div class="field"><label for="k-note">ملاحظة</label><input class="input" id="k-note" autocomplete="off" placeholder="${B.t.notePh}" value="${esc(c ? c.note : '')}"></div></div>
      ${opening}<div id="k-warn"></div>
    </form>
    <div class="sheet-foot"><button class="btn btn-primary grow" data-act="k-save">${c ? 'حفظ' : 'إضافة'}</button></div>`,
    () => { if (!c) $('#k-name').focus({preventScroll: true}); });
}
function savePartyForm(){
  const s = sheetState, u = me(); if (!s || s.kind !== 'co') return;
  const B = BOOK[s.b];
  const name = $('#k-name').value.trim().replace(/\s+/g, ' ');
  const warn = msg => { $('#k-warn').innerHTML = `<div class="warnbox">${ic('alert')}<span>${msg}</span></div>`; };
  if (!name) { warn(B.t.nameMissing); $('#k-name').focus(); return; }
  const patch = {name, phone: $('#k-phone').value.trim(), note: $('#k-note').value.trim()};
  if (s.id) { const ch = editParty(B, s.id, patch); closeSheet(); render(); toast(ch ? B.t.saved : 'لا يوجد تغيير'); return; }
  let open = parseAmount($('#k-open').value);
  open = open > 0 ? (s.openCur === 'IQD' ? Math.round(open) : r2(open)) : 0;
  if (open && !s.openDir) { warn(`حدّد اتجاه الرصيد السابق: ${B.t.in} أو ${B.t.out}.`); return; }
  const dup = B.st.list.find(x => norm(x.name) === norm(name));
  if (dup && !s.dupOk) { s.dupOk = true; warn(`${B.t.dup} (${esc(dup.name)}). ${B.t.dupAgain}`); return; }
  const c = addParty(B, patch, open ? {amount: open, cur: s.openCur, dir: s.openDir} : null);
  closeSheet(); B.ui.q = '';
  go({view: {type: B.view, id: c.id}});
  toast(open && u.role !== 'owner' ? `${B.t.added}، والرصيد السابق بانتظار موافقة ${ownerName()}` : B.t.added);
}
function permRows(u){
  return PERMS.map(p => `<div class="urow"><span class="main"><b>${p.l}</b><small>${p.s}</small></span><button class="switch" role="switch" aria-checked="${!!(u.perms && u.perms[p.k])}" aria-label="${p.l}" data-act="u-perm" data-id="${u.id}" data-k="${p.k}"></button></div>`).join('');
}
function notifyPermRows(u){
  return NOTIFY_PERMS.map(p => `<div class="urow"><span class="main"><b>${p.l}</b><small>${p.s}</small></span><button class="switch" role="switch" aria-checked="${nPerm(u, p.k)}" aria-label="${PERM_SHORT[p.k]}" data-act="u-perm" data-id="${u.id}" data-k="${p.k}"></button></div>`).join('');
}
function openUserSheet(id){
  const u = userById(id); if (!u || u.role === 'owner') return;
  openSheet(`${sheetHead(esc(u.name), u.email ? `<span dir="ltr">${esc(u.email)}</span>` : 'الصلاحيات')}
    <div class="sheet-body">
      <div class="field"><span class="lbl">المسمى الوظيفي</span>
        <div class="seg" role="group" aria-label="المسمى الوظيفي"><button type="button" data-act="u-preset" data-id="${u.id}" data-v="supervisor" aria-pressed="${u.role === 'supervisor'}">مشرف</button><button type="button" data-act="u-preset" data-id="${u.id}" data-v="staff" aria-pressed="${u.role === 'staff'}">موظف</button></div>
        <span class="note">${ic('info')}<span>اختيار المسمى يعيد الصلاحيات الأساسية، ثم يمكنك تعديل كل صلاحية على حدة.</span></span></div>
      <div class="field"><span class="lbl">الصلاحيات</span><div class="list" id="u-perms">${permRows(u)}</div></div>
      <div class="field"><span class="lbl">إشعارات هاتفه</span><div class="list" id="u-nperms">${notifyPermRows(u)}</div>
        <span class="note">${ic('info')}<span>ويصله دائماً قبول كل طلب يسجّله أو رفضه، بعد أن يفعّل الإشعارات من اسمه أعلى التطبيق على هاتفه.</span></span>
        <span class="note" id="u-ndev" data-uid="${u.id}" hidden>${ic('bell')}<span></span></span></div>
      <div class="list"><div class="urow"><span class="main"><b>الحساب مفعّل</b><small>عند إيقافه لن يتمكن من الدخول، وتبقى حركاته باسمه في السجل.</small></span><button class="switch" role="switch" aria-checked="${!!u.active}" aria-label="الحساب مفعّل" data-act="toggle-active" data-id="${u.id}"></button></div></div>
      <p class="note">${ic('shield')}<span>تبقى الموافقة والرفض والحذف من صلاحياتك وحدك.</span></p>
      <button class="btn btn-ghost danger block" data-act="rm-user" data-id="${u.id}">${ic('trash')}إزالة الحساب</button>
    </div>`);
  paintUserDevices(u.id); loadUserDevices(u.id);
}
function openAccount(){
  const m = me();
  openSheet(`${sheetHead(esc(m.name), `<span dir="ltr">${esc(m.email || '')}</span>`)}
    <div class="sheet-body"><div class="kv"><span>الصلاحية</span><span class="role ${m.role}">${ROLES[m.role]}</span></div>
      ${notifyRow()}
      ${isStandalone() ? '' : `<button class="btn btn-ghost block" data-act="install">${ic('phoneapp')}تثبيت التطبيق على الهاتف</button>`}
      <button class="btn btn-ghost danger block" data-act="logout">${ic('logout')}تسجيل الخروج</button></div>`);
}
let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredPrompt = e; });
function openInstall(){
  if (deferredPrompt) { const p = deferredPrompt; deferredPrompt = null; closeSheet(); p.prompt(); return; }
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const steps = ios
    ? '<li>افتح رابط التطبيق من Safari.</li><li>اضغط زر المشاركة (المربع الذي يحتوي على سهم للأعلى).</li><li>اختر «إضافة إلى الشاشة الرئيسية»، ثم «إضافة».</li>'
    : '<li>افتح رابط التطبيق من Chrome.</li><li>اضغط النقاط الثلاث في الأعلى.</li><li>اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».</li>';
  openSheet(`${sheetHead('تثبيت التطبيق', 'لتظهر أيقونة محمود ناجي على شاشة الهاتف')}<div class="sheet-body"><ol class="steps">${steps}</ol></div>`);
}

/* ---------- phone notifications ---------- */
// The phones are notified through Firebase Cloud Messaging. The app has no server of its own: a Google Apps Script in
// the owner's Google account reads, every minute, the log lines marked nt (pushMark above) and sends their nx:
//   wait  — a request from the staff, to the owner's phones;
//   ok    — a customer's debt or payment counted (et), to the staff the owner switched it on for (never to whoever
//           counted it);
//   me    — «تمت الموافقة على طلبك», to whoever made the request, whatever his permissions;
//   no    — «رُفض طلبك» with the reason, to him too;
//   hello — the first notification of a phone just switched on, to that phone only.
// Each phone is one devices/{uid}_{device} document: its FCM token and whether it is on. Switching off, and signing out,
// turn it off and drop the phone's push subscription, so a phone that changes hands stops getting them at once.
// the public half of the project's Web Push certificate (Firebase console → Project settings → Cloud Messaging)
const VAPID_KEY = 'BEgu9-IuzMAScsz4SmdY25kI8rNCSvTy7Bj2YMdkX_hB2RqRnDn4qOS_h39ixOLrGvztl-2_dJ6o2ghLTcbx2sE';
const NOTIFY = {on: 'daftar-notify', dev: 'daftar-device', tok: 'daftar-notify-token', at: 'daftar-notify-at', busy: false, checked: ''};
const lsGet = k => { try { return localStorage.getItem(k); } catch (err) { return null; } };
const lsSet = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, String(v)); } catch (err) {} };
function deviceId(){
  let d = lsGet(NOTIFY.dev);
  if (!d || !/^[a-z0-9]{20}$/.test(d)) { const abc = 'abcdefghijklmnopqrstuvwxyz0123456789'; d = Array.from(crypto.getRandomValues(new Uint8Array(20)), b => abc[b % 36]).join(''); lsSet(NOTIFY.dev, d); }
  return d;
}
const deviceRef = () => ref('devices', `${me().id}_${deviceId()}`);
function deviceLabel(){ const ua = navigator.userAgent; return /iphone|ipad|ipod/i.test(ua) ? 'آيفون' : /android/i.test(ua) ? 'أندرويد' : /windows/i.test(ua) ? 'كمبيوتر' : /macintosh/i.test(ua) ? 'ماك' : 'جهاز'; }
const deviceData = (token, on) => ({uid: me().id, token: token || '', on, label: deviceLabel(), at: serverTimestamp()});
// iPhones take notifications only in the app added to the home screen
function notifySupport(){
  if ('serviceWorker' in navigator && 'PushManager' in window && typeof Notification !== 'undefined') return 'ok';
  return /iphone|ipad|ipod/i.test(navigator.userAgent) && !isStandalone() ? 'ios' : 'none';
}
const notifyOn = () => !!me() && lsGet(NOTIFY.on) === me().id && notifySupport() === 'ok' && Notification.permission === 'granted';
const within = (p, ms) => Promise.race([p, new Promise((res, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), {code: 'timeout'})), ms))]);
let fcmMod = null;
async function fcmToken(){
  if (!VAPID_KEY) throw Object.assign(new Error('no key'), {code: 'unsupported'});
  if (!fcmMod) fcmMod = await import('https://www.gstatic.com/firebasejs/12.19.0/firebase-messaging.js');
  if (!(await fcmMod.isSupported())) throw Object.assign(new Error('unsupported'), {code: 'unsupported'});
  const reg = await within(navigator.serviceWorker.ready, 10000);
  return fcmMod.getToken(fcmMod.getMessaging(fbApp), {vapidKey: VAPID_KEY, serviceWorkerRegistration: reg});
}
async function dropPush(){ try { const reg = await navigator.serviceWorker.getRegistration(); const sub = reg && await reg.pushManager.getSubscription(); if (sub) await sub.unsubscribe(); } catch (err) {} }
// what this phone will be told, in the account sheet and in its first notification
function notifyWhat(m){
  const late = nPerm(m, 'nLate');
  if (m.role === 'owner') return {title: 'إشعارات الموافقات', sub: 'إشعار على هذا الهاتف بكل طلب يحتاج موافقتك، وكل صباح بالزبائن المتأخرين أكثر من 30 يوما.', hello: 'ستصلك هنا الطلبات التي تحتاج موافقتك، والزبائن المتأخرون أكثر من 30 يوما كل صباح.'};
  const pay = nPerm(m, 'nPay'), debt = nPerm(m, 'nDebt');
  const what = pay && debt ? 'بكل دين أو تسديد للزبائن بعد اعتماده، وعند قبول طلباتك أو رفضها' : pay ? 'بكل تسديد من الزبائن بعد اعتماده، وعند قبول طلباتك أو رفضها'
    : debt ? 'بكل دين جديد على الزبائن بعد اعتماده، وعند قبول طلباتك أو رفضها' : 'عند قبول طلباتك أو رفضها';
  const hello = pay && debt ? 'ديون الزبائن وتسديداتهم بعد اعتمادها، وقبول طلباتك أو رفضها' : pay ? 'تسديدات الزبائن بعد اعتمادها، وقبول طلباتك أو رفضها'
    : debt ? 'ديون الزبائن الجديدة بعد اعتمادها، وقبول طلباتك أو رفضها' : 'قبول طلباتك أو رفضها';
  return {title: 'الإشعارات', sub: `إشعار على هذا الهاتف ${what}${late ? '، وكل صباح بالزبائن المتأخرين أكثر من 30 يوما' : ''}.`, hello: `ستصلك هنا ${hello}${late ? '، والزبائن المتأخرون أكثر من 30 يوما كل صباح' : ''}.`};
}
function notifyRow(){
  const m = me(); if (!m) return '';
  const w = notifyWhat(m), sup = notifySupport(), title = w.title;
  let sub = w.sub, off = false;
  if (sup === 'ios') { sub = 'على الآيفون، ثبّت التطبيق على الشاشة الرئيسية أولاً، ثم فعّل الإشعارات من داخله.'; off = true; }
  else if (sup === 'none') { sub = 'هذا المتصفح لا يدعم الإشعارات.'; off = true; }
  else if (Notification.permission === 'denied') { sub = 'الإشعارات محظورة لهذا التطبيق في المتصفح. اسمح بها من إعدادات الموقع، ثم فعّلها من هنا.'; off = true; }
  return `<div class="list" id="notify-row"><div class="urow"><span class="main"><b>${title}</b><small>${sub}</small></span><button class="switch" role="switch" aria-checked="${!off && notifyOn()}" aria-label="${title}" data-act="notify"${off ? ' disabled' : ''}${NOTIFY.busy ? ' aria-busy="true"' : ''}></button></div></div>`;
}
function paintNotify(){ const el = $('#notify-row'); if (el) el.outerHTML = notifyRow(); }
async function enableNotify(){
  const m = me(); if (!m || NOTIFY.busy) return;
  if (!st.online) { toast('يتطلب تفعيل الإشعارات اتصالاً بالإنترنت'); return; }
  NOTIFY.busy = true; paintNotify();
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw Object.assign(new Error(perm), {code: perm === 'denied' ? 'denied' : 'dismissed'});
    const token = await fcmToken();
    if (!token) throw new Error('no token');
    const r = deviceRef(), b = writeBatch(fs);
    b.set(r, deviceData(token, true));
    b.set(doc(col('log')), Object.assign(logOf('notify_on', null), {label: deviceLabel()}, pushMark({k: 'hello', t: 'تم تفعيل الإشعارات',
      b: notifyWhat(m).hello, dev: r.id, tag: 'hello'})));
    await within(b.commit(), 20000);
    lsSet(NOTIFY.on, m.id); lsSet(NOTIFY.tok, token); lsSet(NOTIFY.at, Date.now()); NOTIFY.checked = m.id;
    toast('تم تفعيل الإشعارات على هذا الهاتف. يصلك إشعار تجريبي خلال دقيقة');
  } catch (err) {
    const c = String((err && err.code) || '');
    toast(c === 'denied' || c.includes('permission-blocked') ? 'لم يُسمح بالإشعارات. اسمح بها من إعدادات الموقع في المتصفح، ثم أعد المحاولة'
      : c === 'dismissed' || c.includes('permission-default') ? 'لم تُفعَّل الإشعارات. اضغط مرة أخرى واختر «السماح»'
      : c === 'unsupported' ? 'هذا المتصفح لا يدعم الإشعارات'
      : c.includes('permission-denied') ? (m.role === 'owner' ? 'لم يتم التفعيل: تحتاج قواعد الحماية في Firebase إلى تحديث' : 'تعذّر تفعيل الإشعارات. يرجى مراجعة المدير')
      : 'تعذّر تفعيل الإشعارات. تأكد من الاتصال بالإنترنت وحاول مرة أخرى');
    console.warn(err);
  } finally { NOTIFY.busy = false; paintNotify(); }
}
function disableNotify(){
  const m = me(); if (!m) return;
  const b = writeBatch(fs);
  b.set(deviceRef(), deviceData(lsGet(NOTIFY.tok), false));
  b.set(doc(col('log')), Object.assign(logOf('notify_off', null), {label: deviceLabel()}));
  commit(b);
  lsSet(NOTIFY.on, null); lsSet(NOTIFY.tok, null); lsSet(NOTIFY.at, null);
  dropPush(); paintNotify();
  toast('تم إيقاف الإشعارات على هذا الهاتف');
}
// signing out: this phone stops getting the notifications of whoever signed out
async function notifyLogout(){
  const m = me(); if (!m || lsGet(NOTIFY.on) !== m.id) return;
  lsSet(NOTIFY.on, null); lsSet(NOTIFY.at, null);
  try { await within(setDoc(deviceRef(), deviceData(lsGet(NOTIFY.tok), false)), 3000); } catch (err) {}
  lsSet(NOTIFY.tok, null);
  await dropPush();
}
// Each start keeps this phone's token current (tokens change, and go stale after weeks); a phone whose notifications
// were blocked from the browser's settings is switched off. The sender switches off a token it is told no longer exists.
async function refreshNotify(){
  const m = me(); if (!m || NOTIFY.checked === m.id || lsGet(NOTIFY.on) !== m.id || !st.online) return;
  NOTIFY.checked = m.id;
  if (notifySupport() !== 'ok' || Notification.permission !== 'granted') {
    lsSet(NOTIFY.on, null); setDoc(deviceRef(), deviceData(lsGet(NOTIFY.tok), false)).catch(() => {}); return;
  }
  try {
    let token = await fcmToken();
    const snap = await getDoc(deviceRef()), d = snap.exists() ? snap.data() : null;
    if (d && !d.on && d.err && d.token === token) { await dropPush(); token = await fcmToken(); }
    if (d && d.on && d.token === token && Date.now() - Number(lsGet(NOTIFY.at) || 0) < 7 * 864e5) return;
    await setDoc(deviceRef(), deviceData(token, true));
    lsSet(NOTIFY.tok, token); lsSet(NOTIFY.at, Date.now());
  } catch (err) { console.warn(err); }
}
// the owner sees, on a staff member's page, whether notifications reach a phone of his
const userDevs = {};
async function loadUserDevices(uid){
  try {
    const snap = await getDocsFromServer(query(col('devices'), where('uid', '==', uid)));
    const L = []; snap.forEach(d => { const x = d.data(); if (x.on) L.push(x.label || 'جهاز'); });
    userDevs[uid] = L;
  } catch (err) { userDevs[uid] = null; }
  paintUserDevices(uid);
}
function paintUserDevices(uid){
  const el = $('#u-ndev'); if (!el || el.dataset.uid !== uid) return;
  const L = userDevs[uid];
  el.hidden = !L;
  if (L) el.querySelector('span').textContent = L.length ? `الإشعارات مفعّلة على ${L.length === 1 ? `جهازه (${L[0]})` : countAr(L.length, 'جهاز واحد', 'جهازين', 'أجهزة', 'جهازاً')}.` : 'لم يفعّل الإشعارات على هاتفه بعد.';
}
// tapping a notification: the service worker hands its target to the open app, or opens the app at #go=…
let openWanted = null;
function hashTarget(){
  const m = /^#go=([a-z]+)(?:&id=([A-Za-z0-9_-]+))?$/.exec(location.hash || '');
  if (!m) return null;
  try { history.replaceState(null, '', location.pathname + location.search); } catch (err) {}
  return {go: m[1], id: m[2] || ''};
}
function openTarget(t){
  if (!t) return;
  if (st.phase !== 'app' || !me()) { openWanted = t; return; }
  closeSheet();
  if (t.go === 'approvals' || t.go === 'requests') go({tab: me().role === 'owner' ? 'approvals' : 'requests', view: null});
  else if (t.go === 'customer' && t.id) go({tab: 'customers', view: {type: 'customer', id: t.id}});
  else if (BOOK[t.go] && t.id) go({tab: BOOK[t.go].tab, view: {type: BOOK[t.go].view, id: t.id}});
  else if (t.go === 'customers') go({tab: 'customers', view: null});
  // «تأخر اكثر من 30 يوم» for several customers at once (Late.gs in the notifications script)
  else if (t.go === 'aging') go(can.reports(me()) && can.aging(me()) ? {tab: 'reports', view: null, reportTab: 'aging', agingF: 'all'} : {tab: 'customers', view: null});
}

/* ---------- toast ---------- */
let toastTimer = null;
function toast(text, action){
  clearTimeout(toastTimer);
  $('#toast-root').innerHTML = `<div class="toast" role="status"><span>${esc(text)}</span>${action ? `<button data-act="${action.act}" data-id="${esc(action.id || '')}"${action.a ? ` data-a="${esc(action.a)}"` : ''}>${esc(action.label)}</button>` : ''}</div>`;
  toastTimer = setTimeout(() => { $('#toast-root').innerHTML = ''; }, action ? 6500 : 3200);
}
function toastErr(err){
  const c = (err && err.code) || '';
  if (c.includes('permission-denied')) toast('لم يتم الحفظ: لا تملك صلاحية لهذا الإجراء');
  else if (c.includes('unavailable') || c.includes('offline') || c.includes('network')) toast('لا يوجد اتصال بالإنترنت حالياً. حاول عند عودة الاتصال');
  else toast('حدث خطأ، حاول مرة أخرى');
  console.warn(err);
}
function copyText(text, ok, el){
  const fallback = () => {
    if (el) { const r = document.createRange(); r.selectNodeContents(el); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); toast('تم تحديد النص، انسخه من قائمة الهاتف'); }
    else toast('تعذّر النسخ. حدّد النص وانسخه يدوياً');
  };
  try { const p = navigator.clipboard && navigator.clipboard.writeText(text); if (p && p.then) p.then(() => toast(ok), fallback); else fallback(); }
  catch (err) { fallback(); }
}

/* ---------- subscriptions ---------- */
let ownSub = null, dataSubs = [], viewSubs = [], viewKeyActive = '';
function ents(snap){ const out = []; snap.forEach(d => { const e = Object.assign({id: d.id}, d.data()); st.cache.set(e.id, e); out.push(e); }); return out; }
function onSubErr(err){ console.warn(err); if (err && err.code === 'permission-denied') toast('لا تملك صلاحية عرض هذه البيانات'); }
// Leaving a customer's (or company's) page drops its entries too: kept after their listener stops, they went stale,
// and bal() preferred them to the live balance, so the list and the next approval's WhatsApp message showed an old
// figure (a payment approved after leaving the page said «المتبقي» from before the debts approved meanwhile).
function stopView(){ viewSubs.splice(0).forEach(f => { try { f(); } catch (err) {} }); viewKeyActive = ''; st.custEntries = null; for (const B of BOOKS) B.st.entries = null; }
function stopData(){ dataSubs.splice(0).forEach(f => { try { f(); } catch (err) {} }); stopView(); BOOKS.forEach(stopBook); st.custReady = false; }
// A two-way book is read only by the owner and staff with its permission («الشركات», «الديون الخاصة»), so its listeners
// follow that permission while the app is open. permission-denied here means the database rules for it are not published.
const bSubErr = B => err => { console.warn(err); if (err && err.code === 'permission-denied') { B.st.blocked = true; render(); } };
function stopBook(B){ B.subs.splice(0).forEach(f => { try { f(); } catch (err) {} }); Object.assign(B.st, {ready: false, list: [], byId: {}, pending: []}); }
function syncBooks(){
  for (const B of BOOKS) {
    const want = st.phase === 'app' && !!me() && can.book(B, me());
    if (want && !B.subs.length) {
      B.st.blocked = false;
      B.subs.push(onSnapshot(col(B.col), snap => {
        const L = []; snap.forEach(d => L.push(Object.assign({id: d.id}, d.data())));
        // removed accounts stay in byId for names in the log, and leave every list
        B.st.byId = Object.fromEntries(L.map(c => [c.id, c])); B.st.list = L.filter(c => !c.archived).sort(nameOrder); B.st.ready = true; render();
      }, bSubErr(B)));
      B.subs.push(onSnapshot(query(col(B.ecol), where('status', '==', 'pending')), snap => { B.st.pending = ents(snap); render(); }, bSubErr(B)));
    } else if (!want && B.subs.length) stopBook(B);
  }
}
function startData(){
  stopData();
  dataSubs.push(onSnapshot(col('users'), snap => {
    const L = []; snap.forEach(d => L.push(Object.assign({id: d.id}, d.data())));
    st.users = L; st.usersById = Object.fromEntries(L.map(u => [u.id, u])); render();
  }, onSubErr));
  dataSubs.push(onSnapshot(ref('meta', 'shop'), snap => { if (snap.exists()) st.shop = Object.assign({}, SHOP_DEFAULT, snap.data()); render(); }, onSubErr));
  dataSubs.push(onSnapshot(col('customers'), snap => {
    const L = []; snap.forEach(d => L.push(Object.assign({id: d.id}, d.data())));
    // archived customers (cleared by «تصفير الدفتر») stay in custById for names in the log, and leave every list
    st.custById = Object.fromEntries(L.map(c => [c.id, c])); st.customers = L.filter(c => !c.archived).sort(nameOrder); st.custReady = true; render();
  }, onSubErr));
  dataSubs.push(onSnapshot(query(col('entries'), where('status', '==', 'pending')), snap => { st.pending = ents(snap); render(); }, onSubErr));
  syncBooks();
}
function subKey(){
  if (ui.view) return `${ui.view.type}:${ui.view.id || ''}`;
  if (ui.tab === 'reports') return `reports:${ui.reportTab}:${ui.monthOffset}`;
  return `tab:${ui.tab}`;
}
function syncView(){
  const key = subKey();
  if (key === viewKeyActive) return;
  stopView(); viewKeyActive = key;
  const m = me(); if (!m) return;
  if (ui.view && ui.view.type === 'customer') {
    const cid = ui.view.id;
    st.custEntries = {cid, list: [], loaded: false};
    viewSubs.push(onSnapshot(query(col('entries'), where('cid', '==', cid)), snap => {
      st.custEntries = {cid, list: ents(snap), loaded: true};
      if (m.role === 'owner' && !snap.metadata.fromCache && !snap.metadata.hasPendingWrites) healWith(cid, st.custEntries.list);
      render();
    }, onSubErr));
  } else if (ui.view && bookByView(ui.view.type)) {
    const B = bookByView(ui.view.type), id = ui.view.id;
    B.st.entries = {id, list: [], loaded: false};
    viewSubs.push(onSnapshot(query(col(B.ecol), where(B.key, '==', id)), snap => {
      B.st.entries = {id, list: ents(snap), loaded: true};
      if (m.role === 'owner' && !snap.metadata.fromCache && !snap.metadata.hasPendingWrites) bHealWith(B, id, B.st.entries.list);
      render();
    }, bSubErr(B)));
  } else if (ui.view && ui.view.type === 'log') {
    st.logList = null;
    viewSubs.push(onSnapshot(query(col('log'), orderBy('at', 'desc'), limit(150)), snap => {
      const L = []; snap.forEach(d => L.push(Object.assign({id: d.id}, d.data()))); st.logList = L; render();
    }, onSubErr));
  } else if (!ui.view && ui.tab === 'requests') {
    viewSubs.push(onSnapshot(query(col('entries'), where('by', '==', m.id), where('status', '==', 'pending')), snap => { st.myPending = ents(snap); render(); }, onSubErr));
    viewSubs.push(onSnapshot(query(col('entries'), where('by', '==', m.id), where('status', '==', 'rejected')), snap => { st.myRejected = ents(snap).sort((a, b) => b.at - a.at).slice(0, 40); render(); }, onSubErr));
    for (const B of BOOKS) {
      B.st.myPending = []; B.st.myRejected = [];
      if (!can.book(B, m)) continue;
      viewSubs.push(onSnapshot(query(col(B.ecol), where('by', '==', m.id), where('status', '==', 'pending')), snap => { B.st.myPending = ents(snap); render(); }, bSubErr(B)));
      viewSubs.push(onSnapshot(query(col(B.ecol), where('by', '==', m.id), where('status', '==', 'rejected')), snap => { B.st.myRejected = ents(snap).sort((a, b) => b.at - a.at).slice(0, 40); render(); }, bSubErr(B)));
    }
  } else if (!ui.view && ui.tab === 'reports') {
    if (ui.reportTab === 'today') {
      st.today = null;
      viewSubs.push(onSnapshot(query(col('entries'), where('at', '>=', parseISO(todayISO()).getTime())), snap => { st.today = ents(snap); render(); }, onSubErr));
    } else if (ui.reportTab === 'aging') {
      st.aging = null;
      if (can.aging(m)) viewSubs.push(onSnapshot(query(col('entries'), where('status', '==', 'approved')), snap => { st.aging = ents(snap); render(); }, onSubErr));
    } else loadMonth();
  }
}
async function ensureUserDoc(u){
  if (st.creating) return;
  st.creating = true;
  try {
    const email = (u.email || '').trim().toLowerCase();
    const isOwner = (await sha256(email)) === OWNER_HASH;
    const name = (u.displayName || st.signupName || email.split('@')[0]).trim();
    if (isOwner) {
      if (!u.emailVerified) { st.phase = 'verify'; render(); return; }
      await setDoc(ref('users', u.uid), {name, email: u.email, role: 'owner', active: true, perms: {}, code: 1, seq: 0, createdAt: Date.now()});
      const shop = await getDoc(ref('meta', 'shop')).catch(() => null);
      if (shop && !shop.exists()) await setDoc(ref('meta', 'shop'), Object.assign({}, SHOP_DEFAULT));
    } else {
      await setDoc(ref('users', u.uid), {name, email: u.email, role: 'staff', active: false, perms: Object.assign({}, SIGNUP_PERMS), code: 0, seq: 0, createdAt: Date.now()});
    }
  } catch (err) {
    st.phase = err && err.code === 'permission-denied' ? 'rules' : 'error';
    st.fatal = (err && (err.code || err.message)) || '';
    render();
  } finally { st.creating = false; }
}
onAuthStateChanged(auth, u => {
  if (ownSub) { ownSub(); ownSub = null; }
  stopData(); st.me = null; closeSheet();
  if (!u) { st.phase = 'auth'; render(); return; }
  st.phase = 'boot'; render();
  ownSub = onSnapshot(ref('users', u.uid), snap => {
    if (!snap.exists()) { if (!snap.metadata.fromCache) ensureUserDoc(u); return; }
    st.me = Object.assign({id: u.uid}, snap.data());
    if (!st.me.active) { stopData(); st.phase = 'waiting'; render(); return; }
    if (st.phase !== 'app') {
      st.phase = 'app'; startData();
      if (openWanted) { const t = openWanted; openWanted = null; openTarget(t); }
      refreshNotify();
      // ask the browser not to clear this app's saved data (the sign-in and the offline copy) when space runs low
      try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (err) {}
    } else syncBooks();
    render();
  }, err => {
    st.phase = err && err.code === 'permission-denied' ? 'rules' : 'error';
    st.fatal = (err && (err.code || err.message)) || '';
    render();
  });
});

/* ---------- actions ---------- */
function authWarn(msg, good){ const w = $('#a-warn'); if (w) w.innerHTML = `<div class="warnbox${good ? ' good' : ''}">${ic(good ? 'check' : 'alert')}<span>${msg}</span></div>`; }
async function doAuth(){
  const su = ui.authMode === 'signup';
  const email = $('#a-email').value.trim(), pass = $('#a-pass').value, name = su ? $('#a-name').value.trim() : '';
  if (su && !name) return authWarn('أدخل اسمك.');
  if (!email) return authWarn('أدخل البريد الإلكتروني.');
  if (pass.length < 6) return authWarn('يجب أن تتكون كلمة المرور من 6 أحرف أو أكثر.');
  const btn = $('#a-submit'); if (btn) btn.disabled = true;
  try {
    if (su) {
      st.signupName = name;
      const cred = await createUserWithEmailAndPassword(auth, email, pass);
      await updateProfile(cred.user, {displayName: name}).catch(() => {});
      if ((await sha256(email.toLowerCase())) === OWNER_HASH) await sendEmailVerification(cred.user).catch(() => {});
    } else {
      await signInWithEmailAndPassword(auth, email, pass);
    }
    rememberEmail(email);
  } catch (err) { authWarn(authMsg(err)); if ($('#a-submit')) $('#a-submit').disabled = false; }
}
const A = {
  'auth-mode'(d){ ui.authMode = d.v; render(); },
  async 'forgot'(){
    const email = $('#a-email').value.trim();
    if (!email) return authWarn('أدخل بريدك الإلكتروني أعلاه، ثم اضغط «نسيت كلمة المرور».');
    try { await sendPasswordResetEmail(auth, email); authWarn('أرسلنا إلى بريدك الإلكتروني رابطاً لتغيير كلمة المرور.', true); } catch (err) { authWarn(authMsg(err)); }
  },
  async 'verify-done'(){
    const u = auth.currentUser; if (!u) return;
    try {
      await u.reload();
      if (!auth.currentUser.emailVerified) { const w = $('#v-warn'); if (w) w.innerHTML = `<div class="warnbox">${ic('alert')}<span>لم يتم تأكيد البريد الإلكتروني بعد. افتح الرابط المرسل إلى بريدك أولاً.</span></div>`; return; }
      await auth.currentUser.getIdToken(true);
      st.phase = 'boot'; render();
      ensureUserDoc(auth.currentUser);
    } catch (err) { toastErr(err); }
  },
  'verify-resend'(){ const u = auth.currentUser; if (u) sendEmailVerification(u).then(() => toast('أعدنا إرسال الرابط'), err => toast(authMsg(err))); },
  async 'logout'(){ closeSheet(); clearTimeout(toastTimer); $('#toast-root').innerHTML = ''; ui.authMode = 'login'; ui.tab = 'customers'; ui.view = null; ui.q = ''; ui.filter = 'all'; await notifyLogout(); signOut(auth); },
  'notify'(){ if (NOTIFY.busy) return; if (notifyOn()) disableNotify(); else enableNotify(); },
  'reload'(){ location.reload(); },
  'account'(){ openAccount(); },
  'install'(){ openInstall(); },
  'tab'(d){ if (ui.tab === d.tab && !ui.view) { window.scrollTo(0, 0); return; } go({tab: d.tab, view: null}); },
  'back'(){ go({view: null}); },
  'go'(d){ go({view: {type: d.v}}); },
  'filter'(d){ ui.filter = d.f; const c = $('#cust-chips'); if (c) c.innerHTML = chipsHTML(); $('#cust-list').innerHTML = custListHTML(); },
  'open-cust'(d){ go({view: {type: 'customer', id: d.id}}); },
  'add-cust'(d){ openCustomerForm(null, d.name); },
  'edit-cust'(d){ openCustomerForm(d.id); },
  'adjust'(){ if (can.adjust(me()) && ui.view && ui.view.type === 'customer' && custList(ui.view.id)) openAdjust(ui.view.id); },
  'a-cur'(d){ const s = sheetState; if (!s || s.kind !== 'adjust') return; s.cur = d.v; s.err = ''; adjustFill(); },
  'a-save'(){ saveAdjust(); },
  'rm-cust'(d){ const A = ACCOUNT[d.a || 'cust']; if (A && can.removeAccount(me()) && ui.view && ui.view.type === A.view) openRemoveAccount(A, ui.view.id); },
  'rm-cust-go'(){ runRemoveAccount(); },
  'restore-cust'(d){ const A = ACCOUNT[d.a || 'cust']; if (A && can.removeAccount(me())) restoreAccount(A, d.id); },
  'new-entry'(d){ openEntryForm({cid: ui.view.id, type: d.type}); },
  'open-entry'(d){ openEntryDetail(d.id); },
  'edit-entry'(d){ const e = ent(d.id); if (!e) return; const B = bookOf(e); if (B) openBookEntryForm(B, {id: e[B.key], edit: e}); else openEntryForm({cid: e.cid, edit: e}); },
  'resend'(d){ const e = ent(d.id); if (!e) return; const [t, m] = messageFor(e, bal(e.cid)); openMessage(t, e.cid, m); },
  'del-entry'(d){ openDelete(d.id); },
  'confirm-del'(d){ const e = ent(d.id); if (!e) return; const del = deleteEntry(e); closeSheet(); render(); toast('تم الحذف، وبقيت الحركة في السجل', {act: 'undo', id: e.id, label: 'تراجع'}); st.lastDeleted = del; },
  'undo'(){ if (st.lastDeleted) { restoreEntry(st.lastDeleted); st.lastDeleted = null; } $('#toast-root').innerHTML = ''; },
  async 'restore'(d){
    let e = ent(d.id);
    if (!e) { try { const s = await getDoc(ref(BOOK[d.b] ? BOOK[d.b].ecol : 'entries', d.id)); if (s.exists()) { e = Object.assign({id: s.id}, s.data()); st.cache.set(e.id, e); } } catch (err) { toastErr(err); return; } }
    if (e && accountGone(e)) { toast(accountOf(e).t.away); return; }
    if (e && e.status === 'deleted') { restoreEntry(e); closeSheet(); toast('استُعيدت الحركة إلى الحساب'); }
    else toast('هذه الحركة موجودة في الحساب أصلاً');
  },
  'approve'(d){
    const e = ent(d.id); if (!e || e.status !== 'pending' || accountGone(e)) return;
    const B = bookOf(e); if (B) { approveEntry(e); closeSheet(); render(); toast(B.t.approved); return; }
    const before = bal(e.cid);
    const ne = approveEntry(e);
    render();
    const [t, m] = messageFor(ne, withEffect(before, ne)); openMessage(t, ne.cid, m);
  },
  'reject'(d){ openReject(d.id); },
  'reason'(d){ const t = $('#r-reason'); t.value = d.v; t.focus(); },
  'do-reject'(d){ const e = ent(d.id); if (!e) return; const B = bookOf(e); rejectEntry(e, $('#r-reason').value.trim()); closeSheet(); render(); toast(`تم الرفض، ولم تُحتسب على ${B ? B.t.who : 'الزبون'}`); },
  'remind'(){ openMessage('تذكير بالدين', ui.view.id, msgRemind(ui.view.id)); },
  'send-statement'(d){
    const B = BOOK[d.b];
    if (!B) { openMessage('كشف الحساب', ui.view.id, msgStatement(ui.view.id)); return; }
    if (!ui.view || ui.view.type !== B.view || !bList(B, ui.view.id) || !can.message(me())) return;
    openMessageTo('كشف الحساب', party(B, ui.view.id), bMsgStatement(B, ui.view.id), B.t.msg.noPhone);
  },
  'copy'(d){ copyText(d.text, 'تم النسخ'); },
  'copy-msg'(){ const el = $('#msg'); copyText(el.textContent, 'تم نسخ الرسالة', el); },
  'close-sheet'(){ closeSheet(); },
  'rtab'(d){ ui.reportTab = d.v; render(); },
  'aging-f'(d){ ui.agingF = d.f; render(); if (d.go) { const el = $('#aging-list'); if (el) el.scrollIntoView({block: 'start', behavior: 'smooth'}); } },
  'month'(d){ ui.monthOffset = Number(d.o); render(); },
  'export'(d, el){ if (can.exportAll(me())) exportExcel(el); },
  'import'(){ if (me().role === 'owner') openImport(); },
  'imp-go'(){ runImport(); },
  'reset'(){ if (me().role === 'owner') openReset(); },
  'rs-backup'(d, el){ resetBackup(el); },
  'phones'(){ if (me().role === 'owner') openPhones(); },
  'ph-go'(){ runPhones(); },
  'rs-go'(){ runReset(); },
  'f-type'(d){ const s = sheetState; s.type = d.v; if (d.v === 'pay') s.due = null; else if (!s.due) s.due = addDays($('#f-date').value || todayISO(), 30); $('#f-due').value = s.due || ''; s.err = ''; formSync(); },
  'f-cur'(d){ sheetState.cur = d.v; formatAmountInput($('#f-amount'), d.v); formSync(); },
  'f-due'(d){ const n = Number(d.d); sheetState.due = n ? addDays($('#f-date').value || todayISO(), n) : null; $('#f-due').value = sheetState.due || ''; formSync(); },
  'f-save'(){ saveEntryForm(); },
  'c-cur'(d){ sheetState.openCur = d.v; document.querySelectorAll('[data-act="c-cur"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === d.v))); formatAmountInput($('#c-open'), d.v); },
  'c-save'(){ saveCustomerForm(); },
  'co-filter'(d){ const B = BOOK[d.b] || BOOK.co; B.ui.filter = d.f; const c = $(`#${B.id}-chips`); if (c) c.innerHTML = bChipsHTML(B); $(`#${B.id}-list`).innerHTML = bListHTML(B); },
  'open-co'(d){ const B = BOOK[d.b] || BOOK.co; go({view: {type: B.view, id: d.id}}); },
  'add-co'(d){ const B = BOOK[d.b] || BOOK.co; if (can.book(B, me())) openPartyForm(B, null, d.name); },
  'edit-co'(d){ const B = BOOK[d.b] || BOOK.co; if (can.editParty(B, me())) openPartyForm(B, d.id); },
  'new-co-entry'(d){ const B = ui.view && bookByView(ui.view.type); if (B) openBookEntryForm(B, {id: ui.view.id, type: d.type}); },
  'g-type'(d){ const s = sheetState, B = BOOK[s.b]; s.type = d.v; if (!B.types[d.v].inv) s.due = null; else if (!s.due) s.due = addDays($('#g-date').value || todayISO(), 30); $('#g-due').value = s.due || ''; s.err = ''; bFormSync(); },
  'g-cur'(d){ sheetState.cur = d.v; formatAmountInput($('#g-amount'), d.v); bFormSync(); },
  'g-due'(d){ const n = Number(d.d); sheetState.due = n ? addDays($('#g-date').value || todayISO(), n) : null; $('#g-due').value = sheetState.due || ''; bFormSync(); },
  'g-save'(){ saveBookEntryForm(); },
  'k-dir'(d){ sheetState.openDir = Number(d.v); document.querySelectorAll('[data-act="k-dir"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === d.v))); },
  'k-cur'(d){ sheetState.openCur = d.v; document.querySelectorAll('[data-act="k-cur"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === d.v))); formatAmountInput($('#k-open'), d.v); },
  'k-save'(){ savePartyForm(); },
  'activate'(d){
    const u = userById(d.id); if (!u) return;
    const code = st.shop.nextCode || 2, b = writeBatch(fs);
    b.update(ref('users', u.id), {active: true, role: 'staff', perms: Object.assign({}, PRESETS.staff), code});
    b.set(ref('meta', 'shop'), {nextCode: code + 1}, {merge: true});
    b.set(doc(col('log')), Object.assign(logOf('user_active', null), {name: u.name, active: true}));
    commit(b);
    st.usersById[u.id] = Object.assign({}, u, {active: true, role: 'staff', perms: Object.assign({}, PRESETS.staff), code});
    openUserSheet(u.id);
    toast(`تم تفعيل حساب ${u.name}. حدّد صلاحياته`);
  },
  'edit-user'(d){ openUserSheet(d.id); },
  'u-perm'(d, el){
    const u = userById(d.id); if (!u || u.role === 'owner') return;
    const on = NOTIFY_PERMS.some(p => p.k === d.k) ? !nPerm(u, d.k) : !(u.perms && u.perms[d.k]);
    el.setAttribute('aria-checked', String(on));
    userWrite(u, {[`perms.${d.k}`]: on}, {type: 'user_perm', perm: d.k, on});
    toast(on ? `مُنح ${u.name} صلاحية «${PERM_SHORT[d.k]}»${NOTIFY_PERMS.some(p => p.k === d.k) ? '. يفعّل الإشعارات من اسمه أعلى التطبيق على هاتفه' : ''}` : `سُحبت صلاحية «${PERM_SHORT[d.k]}» من ${u.name}`);
  },
  'u-preset'(d){
    const u = userById(d.id); if (!u || u.role === 'owner') return;
    const perms = Object.assign({}, PRESETS[d.v]);
    document.querySelectorAll('[data-act="u-preset"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === d.v)));
    $('#u-perms').innerHTML = permRows(Object.assign({}, u, {perms}));
    $('#u-nperms').innerHTML = notifyPermRows(Object.assign({}, u, {perms}));
    userWrite(u, {role: d.v, perms}, {type: 'user_role', role: d.v});
    toast(`أصبح ${u.name} «${ROLES[d.v]}» بالصلاحيات الأساسية`);
  },
  'toggle-active'(d, el){
    const u = userById(d.id); if (!u || u.role === 'owner') return;
    const active = !u.active;
    el.setAttribute('aria-checked', String(active));
    userWrite(u, {active}, {type: 'user_active', active});
    toast(active ? `تمت إعادة تفعيل حساب ${u.name}` : `تم إيقاف حساب ${u.name}`);
  },
  'rm-user'(d){ if (me().role === 'owner') openRemoveUser(d.id); },
  'bulk'(){ if (can.message(me()) && can.seeBalances(me())) openBulk(); },
  'bulk-restart'(){ const s = sheetState; if (!s || s.kind !== 'bulk') return; s.sent = new Set(); bulkSave(s.sent); renderBulk(); },
  'rm-user-go'(d){
    const u = userById(d.id); if (!u || u.role === 'owner' || me().role !== 'owner') return;
    userWrite(u, {removed: true, active: false, removedAt: Date.now(), removedBy: me().id}, {type: 'user_removed'});
    st.usersById[u.id] = Object.assign({}, u, {removed: true, active: false});
    st.users = st.users.map(x => x.id === u.id ? st.usersById[u.id] : x);
    closeSheet(); render();
    toast(`تمت إزالة حساب ${u.name}`);
  },
  'unrm-user'(d){
    const u = userById(d.id); if (!u || u.role === 'owner' || me().role !== 'owner') return;
    userWrite(u, {removed: false}, {type: 'user_restored'});
    toast(u.code ? `تمت استعادة حساب ${u.name}. فعّله من صفحته ليتمكن من الدخول` : `أُعيد حساب ${u.name} إلى قائمة الحسابات بانتظار التفعيل`);
  }
};

document.addEventListener('click', ev => {
  const scrim = ev.target.closest('[data-scrim]');
  if (scrim && ev.target === scrim) { closeSheet(); return; }
  const bulk = ev.target.closest('a[data-bulk]');
  if (bulk) { bulkSent(bulk.dataset.bulk); return; }
  const el = ev.target.closest('[data-act]');
  if (!el || el.tagName === 'A') return;
  const fn = A[el.dataset.act]; if (!fn) return;
  ev.preventDefault();
  fn(el.dataset, el);
});
document.addEventListener('input', ev => {
  const t = ev.target;
  if (t.id === 'q') { ui.q = t.value; $('#cust-list').innerHTML = custListHTML(); return; }
  const qb = BOOKS.find(B => t.id === `${B.id}-q`);
  if (qb) { qb.ui.q = t.value; $(`#${qb.id}-list`).innerHTML = bListHTML(qb); return; }
  if (t.id === 'g-amount') { formatAmountInput(t, sheetState.cur); sheetState.err = ''; bFormSync(); return; }
  if (t.id === 'k-open') { formatAmountInput(t, sheetState.openCur); return; }
  if (t.id === 'f-amount') { formatAmountInput(t, sheetState.cur); sheetState.err = ''; formSync(); return; }
  if (t.id === 'a-amount') { formatAmountInput(t, sheetState.cur); sheetState.err = ''; adjustSync(); return; }
  if (t.dataset && t.dataset.money) { formatAmountInput(t, t.dataset.money); return; }
  if (t.id === 'c-open') { formatAmountInput(t, sheetState.openCur); return; }
  if (t.id === 'rs-word') { if (sheetState) { sheetState.word = t.value; sheetState.err = ''; } return; }
  if (t.classList && t.classList.contains('bulk-phone')) { bulkTyped(t); return; }
  if (t.id && t.closest('#app')) t.dataset.dirty = '1';
});
document.addEventListener('change', ev => {
  const t = ev.target;
  if (t.id === 'imp-file') { const f = t.files && t.files[0]; t.value = ''; readImportFile(f); return; }
  if (t.id === 'ph-file') { const f = t.files && t.files[0]; t.value = ''; readPhonesFile(f); return; }
  if (t.id === 'f-due') { sheetState.due = t.value || null; formSync(); return; }
  if (t.id === 'f-date') formSync();
  if (t.id === 'g-due') { sheetState.due = t.value || null; bFormSync(); return; }
  if (t.id === 'g-date') bFormSync();
});
document.addEventListener('submit', ev => {
  ev.preventDefault();
  const id = ev.target.id;
  if (id === 'auth-form') doAuth();
  else if (id === 'entry-form') saveEntryForm();
  else if (id === 'cust-form') saveCustomerForm();
  else if (id === 'adjust-form') saveAdjust();
  else if (id === 'co-entry-form') saveBookEntryForm();
  else if (id === 'co-form') savePartyForm();
  else if (id === 'reject-form') A['do-reject']({id: sheetState.id});
  else if (id === 'settings-form') {
    const name = $('#s-name').value.trim() || SHOP_DEFAULT.name, phone = $('#s-phone').value.trim();
    const b = writeBatch(fs);
    b.set(ref('meta', 'shop'), {name, phone}, {merge: true});
    b.set(doc(col('log')), logOf('settings', null));
    commit(b);
    document.querySelectorAll('#app [data-dirty]').forEach(el => { delete el.dataset.dirty; });
    toast('تم حفظ الإعدادات');
  }
});
document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && $('#sheet-root').innerHTML) closeSheet(); });
window.addEventListener('online', () => { st.online = true; renderNet(); if (st.phase === 'app') refreshNotify(); });
window.addEventListener('offline', () => { st.online = false; renderNet(); });

/* ---------- offline shell ---------- */
openWanted = hashTarget();
window.addEventListener('hashchange', () => { const t = hashTarget(); if (t) openTarget(t); });
if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', ev => { const d = ev.data || {}; if (d.type === 'open') openTarget({go: String(d.go || ''), id: String(d.id || '')}); });
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && st.phase === 'app') toast('يتوفر تحديث جديد للتطبيق', {act: 'reload', label: 'تحديث'}); });
}
