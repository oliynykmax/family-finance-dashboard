import { reporting } from "../../dashboard/core/reporting.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { payments, analytics, snapshot } from "../../dashboard/worker/android-views.ts";

const base={date:"2026-12-10",paid:"",account:"bank",owner:"member2",brand:"Sample Market",currency:"EUR",category:"Groceries",flow:"expense",amount:-12.50};
const fixture=[
    {...base,id:"purchase",loc:"example-place"},
    {...base,id:"refund",amount:2.50},
    {...base,id:"income",owner:"member1",flow:"income",amount:50,category:"Salary"},
    {...base,id:"out",flow:"transfer",account:"bank",amount:-20,peer:"self"},
    {...base,id:"in",flow:"transfer",account:"other",amount:20,amount_orig:800,currency:"UAH",peer:"self",transferFrom:"out"},
    {...base,id:"offset",flow:"offset",amount:999}
];
const accountFixture={bank:{label:"Sample Bank"},other:{label:"Other Account"}};
const finance={
    transactions:async()=>fixture,
    deletedPayments:async()=>[{id:"removed",unresolved:true,deletedAt:"2026-12-10",date:"2026-12-10"}],
    categories:async()=>({spending:["Groceries"],income:["Salary"]}),
    accounts:async()=>accountFixture,
    places:async()=>({"example-place":{lat:60,lon:24,approx:true}}),
    forecast:async()=>({month:"2026-12",actual:[],estimable:false}),
    subscriptions:async()=>[]
};
async function readPayments(f={},source=finance){
    const args={search:"",type:"",month:"",category:"",account:"",owner:"",place:"",merchant:"",offset:0,...f};
    return payments(source,args);
}
test("pairs transfers, retains refunds, excludes offsets, and searches amounts",async()=>{
    const r=await readPayments();
    assert.equal(r.total,4);
    assert.ok(r.shown.every(row=>row.daySpent===10));
    assert.equal(r.shown.filter(row=>row.flow==="transfer").length,1);
    assert.equal(r.shown.find(row=>row.flow==="transfer").name,"Sample Bank to Other Account");
    assert.equal((await readPayments({type:"refund"})).shown[0].id,"refund");
    assert.equal((await readPayments({search:"12,50",owner:"member2"})).shown[0].id,"purchase");
    assert.equal((await readPayments({merchant:"Sample Market",place:"example-place"})).shown[0].id,"purchase");
});
test("a receiving-account filter preserves the incoming amount and currency",async()=>{
    const r=await readPayments({type:"transfer",account:"other"});
    assert.equal(r.total,1);
    const [row]=r.shown;
    assert.equal(row.id,"in");
    assert.equal(row.amount,20);
    assert.equal(row.original,800);
    assert.equal(row.unit,"UAH");
    assert.equal(row.label,"Other Account");
});
test("paginates without hiding unresolved deleted records",async()=>{
    assert.equal((await readPayments({offset:2})).shown.length,2);
    assert.equal((await readPayments({type:"deleted"})).shown[0].id,"removed");
});
test("month analytics nets refunds and excludes transfers",async()=>{
    const run=()=>analytics(finance,"2026-12","","","2026-12-10","");
    const v=await run();
    assert.equal(v.total[0],10);
    assert.equal(v.total[1],50);
    assert.equal(v.places[0][3],60);
    assert.equal(v.forecast.month,"2026-12");
});

test("future-dated spending stays out of current actuals, chart, and historical totals",async()=>{
    const withFuture={...finance,transactions:async()=>[
        ...fixture,{...base,id:"future",date:"2026-12-11",amount:-100,category:"Travel"}
    ]};
    for(const period of ["2026-12","all"]){
        const run=()=>analytics(withFuture,period,"","","2026-12-10","");
        const v=await run();
        assert.equal(v.total[0],10);
        assert.equal(v.month[0][1],10);
        assert.ok(!v.cats.some(([name])=>name==="Travel"));
        assert.ok(!v.series.some(([date])=>date==="2026-12-11"));
    }
});

test("fallback matching keeps source order, the exact time window, and explicit pairs",async()=>{
    const row=(id, account, date, amount, extra={})=>({...base,id,account,date,amount,peer:"self",flow:"transfer",...extra});
    const rows=[
        row("out","bank","2026-12-10T12:00:00Z",-20),
        row("too-early","other","2026-12-07T11:59:59Z",20),
        row("explicit-in","other","2026-12-10T13:00:00Z",20,{transferFrom:"explicit-out"}),
        row("cross-owner","other","2026-12-10T12:00:00Z",20,{owner:"member1"}),
        row("first","other","2026-12-13T12:00:00Z",20),
        row("closer","other","2026-12-10T12:00:00Z",20),
        row("explicit-out","bank","2026-12-10T13:00:00Z",-20),
    ];
    const result=await readPayments({type:"transfer",account:"other"},{...finance,transactions:async()=>rows});
    const pairs=result.shown.filter(row=>row.pair).map(row=>row.id).sort();
    assert.equal(JSON.stringify(pairs),JSON.stringify(["explicit-in","first"]));
    assert.equal(result.total,5);
});

test("past analytics does not run the current forecast or fetch an empty map",async()=>{
    const run=()=>analytics({...finance,forecast:()=>assert.fail("Unused forecast"),places:()=>assert.fail("Unused map")},"2026-11","","","2026-12-10","");
    const result=await run();
    assert.equal(result.month[0][1],10);
    assert.equal(result.places.length,0);
    assert.equal(result.forecast,undefined);
});

test("canonical merchant selections keep their readable name in payments and analytics",async()=>{
    const source={...finance,transactions:async()=>[
        {...base,id:"first",brand:"Sample Books",merchant:"terminal shop",merchantName:"terminal shop"},
        {...base,id:"second",brand:"Sample Books",merchant:"terminal shop"}
    ]};
    const ledger=await readPayments({merchant:"Sample Books"},source);
    assert.equal(ledger.total,2);
    assert.ok(ledger.shown.every(row=>row.name==="Sample Books"));
    const run=()=>analytics(source,"2026-12","","","2026-12-10","");
    const v=await run();
    assert.equal(JSON.stringify(v.merchants),JSON.stringify([["Sample Books",25]]));
});

test("payment pages keep the 70-row cap and cover ordered results exactly once",async()=>{
    const expected=Array.from({length:158},(_,i)=>({id:"sample-"+i,owner:i<92?"member2":"member1"}));
    // The API returns an unordered ledger; rendered order is independent of it.
    const all=[...expected].reverse().map((row,i)=>({...base,...row,time:i}));
    const source={...finance,transactions:async()=>all};
    const pageIds=async(owner,offset)=>(await readPayments({owner,offset},source)).shown.map(row=>row.id);
    const allPages=await Promise.all([0,70,140].map(offset=>pageIds("",offset)));
    const member2Pages=await Promise.all([0,70,140].map(offset=>pageIds("member2",offset)));
    assert.deepEqual(allPages.map(p=>p.length),[70,70,18]);
    assert.deepEqual(member2Pages.map(p=>p.length),[70,22,0]);
    assert.deepEqual(allPages.flatMap(page=>Array.from(page)),expected.map(row=>row.id));
    assert.deepEqual(member2Pages.flatMap(page=>Array.from(page)),expected.slice(0,92).map(row=>row.id));
});

test("snapshot keeps source currency, EUR equivalent, account identity and balance type",async()=>{
    const result=await snapshot({
        plan:async()=>({month:"2026-12",total:{actual:0},categories:[]}),
        transactions:async()=>[],
        netWorth:async()=>({total:110,accounts:[
            {feed:"monobank_member1",currency:"UAH",amount:5120,eur:110,asOf:"2026-12-11",part:"savings"}
        ],history:[],unavailable:0}),
        accounts:async()=>({monobank_member1:{label:"Monobank (Member 1, UAH)"}}),
        dataStatus:async()=>({checkedAt:"2026-12-11",problems:[]})
    });
    assert.equal(result.worth,110);
    assert.deepEqual(JSON.parse(JSON.stringify(result.reporting)), reporting);
    assert.deepEqual(JSON.parse(JSON.stringify(result.accounts)),
        [["Monobank (Member 1, UAH)","UAH",5120,110,"2026-12-11","monobank_member1","savings"]]);
});

test("category preview keeps owner and period, nets refunds, and scopes its merchant separately", async()=>{
    const source={...finance,transactions:async()=>[
        {...base,id:"first",date:"2026-12-01",brand:"Corner Market",amount:-18},
        {...base,id:"latest",date:"2026-12-11",brand:"Corner Market",amount:-22},
        {...base,id:"refund",date:"2026-12-10",brand:"Corner Market",amount:5},
        {...base,id:"other",date:"2026-12-11",brand:"Daily Market",amount:-15},
        {...base,id:"sibling",brand:"City Transit",category:"Transport",amount:-7},
        {...base,id:"wrong-owner",owner:"member1",brand:"Corner Market",amount:-90},
        {...base,id:"later",date:"2026-12-25",brand:"Corner Market",amount:-100},
        {...base,id:"prior-month",date:"2026-11-30",brand:"Corner Market",amount:-6},
        {...base,id:"non-expense-same-category",date:"2026-12-11",brand:"Corner Market",flow:"transfer",amount:-1}
    ]};
    const run=()=>analytics(source,"2026-12","member2","Groceries","2026-12-11","Corner Market");
    const v=JSON.parse(JSON.stringify(await run()));
    assert.deepEqual(v.total,[50,0]);
    assert.deepEqual(v.merchants,[["Corner Market",35],["Daily Market",15]]);
    assert.deepEqual(v.categoryDetail,{
        payments:3,refunds:1,scopeSpend:57,selectedTotal:35,selectedPayments:2,selectedRefunds:1,through:"2026-12-11",
        siblings:[["Transport",7]]
    });
    assert.deepEqual(v.categoryPayments.map(row=>row.id),["latest","refund","first"]);
    assert.equal(v.categoryPayments[0].label,"Sample Bank");
    assert.deepEqual(v.spendingCategories,["Groceries"]);
    const drilldown=await readPayments({
        month:"2026-12",owner:"member2",category:"Groceries",merchant:"Corner Market",
        reportThrough:v.categoryDetail.through
    },source);
    assert.deepEqual(Array.from(drilldown.shown,(row)=>row.id),v.categoryPayments.map(row=>row.id));
    assert.deepEqual(v.merchantMonth,[["2026-12",35],["2026-11",6]]);
});

test("yearly overview uses all recorded months and retains its separate owner filter",async()=>{
    const source={...finance,transactions:async()=>[
        {...base,id:"december",date:"2026-12-11",amount:-10},
        {...base,id:"november",date:"2026-11-01",amount:-15},
        {...base,id:"salary",date:"2026-12-01",amount:50,flow:"income",category:"Salary"},
        {...base,id:"other-owner",owner:"member1",amount:-11},
        {...base,id:"future-expense",date:"2026-12-12",amount:-100}
    ]};
    const run=()=>analytics(source,"all","member2","","2026-12-11","");
    const v=JSON.parse(JSON.stringify(await run()));
    assert.deepEqual(v.total,[25,50]);
    assert.deepEqual(v.month,[["2026-12",10,50],["2026-11",15,0]]);
    assert.deepEqual(v.people,[["member2",25]]);
    assert.equal(v.forecast,undefined);
    assert.equal(v.categoryDetail,undefined);
});
