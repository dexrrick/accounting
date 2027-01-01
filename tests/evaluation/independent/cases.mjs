// Authored independently of the application. Each posting is [debit, credit, SGD].
const cases=[];
const add=(kind,query,expected,setup)=>cases.push({id:kind+'-'+(1+cases.filter(x=>x.kind===kind).length),kind,query,expected,setup});
const book=' Give the journal entries in SGD. Ignore GST.';
for(const [q,...entries] of [
 ['Bought packing supplies for immediate consumption from petty cash, $48.35.',['expense','cash',48.35]],
 ['Issued ordinary shares for $18,620 deposited into our bank at issue.',['bank','capital',18620]],
 ['Paid $915 from the bank to reduce the principal on our existing term loan. No interest.',['loan','bank',915]],
 ['Received a refundable key deposit of $365 from our tenant into the bank.',['bank','depositDue',365]],
 ['Returned a refundable tender deposit of $650 by bank to the bidder. It was a liability.',['depositDue','bank',650]],
 ['Paid a refundable warehouse security deposit of $4,320 by bank.',['depositHeld','bank',4320]],
 ['Our customer settled an existing $813.75 invoice in cash at the counter.',['cash','receivable',813.75]],
 ['Bought $1,685 of resale merchandise on 30-day terms. Perpetual inventory.',['inventory','payable',1685]],
 ['Accrue $768 of unpaid gross casual wages for work already done. No payroll deductions or contributions.',['expense','payable',768]],
 ['Received an unearned $980 advance for an August workshop by bank in July. Record July only.',['bank','advance',980]],
 ['We delivered the full service against $730 in contract liabilities. No further consideration.',['advance','income',730]],
 ['Amortise $275 of the software licence this quarter using accumulated amortisation.',['expense','contra',275]],
 ['A director loaned our company $2,154 interest free, received by bank today. Repayable on demand.',['bank','loan',2154]],
 ['We returned $193 of defective merchandise to our supplier against unpaid trade invoices. Perpetual system.',['payable','inventory',193]],
 ['A $560 card balance already recorded as a payable was cleared from the bank.',['payable','bank',560]],
 ['The bank automatically deducted $1,080 for our loan instalment comprising $1,000 principal and $80 interest.',['loan','bank',1000],['expense','bank',80]],
 ['Moved $240 of till cash into the business bank account.',['bank','cash',240]],
 ['Our bank received $3,000 as proceeds of a new short-term borrowing.',['bank','loan',3000]],
 ['Recognise $432 consulting fees earned but not collected. The right to payment is unconditional.',['receivable','income',432]],
 ['We used up $184 of prepaid web hosting this month.',['expense','prepaid',184]],
 ['A business partner paid $965 into our bank against a trade receivable of $1,300.',['bank','receivable',965]],
 ['Paid $3,480 by bank for next year’s maintenance plan. No coverage yet.',['prepaid','bank',3480]],
 ['On completion, invoiced a customer $2,236 for design work. Later they paid $1,125 by bank.',['receivable','income',2236],['bank','receivable',1125]],
 ['Received $1,230 by bank before starting a course. Later we taught the whole course. Show both dates.',['bank','advance',1230],['advance','income',1230]],
 ['Bought capital equipment worth $6,245 on supplier credit. Later paid $2,500 of that balance via bank.',['equipment','payable',6245],['payable','bank',2500]]
]) add('posting',q+book,entries);

// Each case requires both accounting and Singapore income-tax treatment.
// The tax checks are screening criteria. Inspect the actual explanation and source.
for(const [q,books,tax] of [
 ['book depreciation on production machinery','depreciat','add.?back|not deductible|non.?deductible|disallow'],
 ['fuel for a company-owned S-plate private passenger car used by our consultants','fuel|petrol|expense','non.?deductible|not deductible|disallow|add.?back'],
 ['a government fine for breaking a safety law','fine|penalt|expense','disallow|add.?back|not deductible|non.?deductible'],
 ['the purchase of a long-lived production lathe for our trade','asset|capitali|plant','capital allowance'],
 ['the cost of routine servicing that restores a machine to original condition','expense|profit or loss','deductible|allowable'],
 ['monthly staff salaries for ordinary trading operations','expense|wage|salary','deductible|allowable'],
 ['a cash dividend paid to ordinary shareholders','equity|retained earnings|distribution','not deductible|disallow|non.?deductible'],
 ['the principal portion of a business loan repayment','liability|loan balance|borrowing','not deductible|non.?deductible|capital in nature'],
 ['a refundable lease security deposit paid to a landlord','receivable|asset|deposit paid','not deductible|non.?deductible|no deduction'],
 ['the annual statutory audit fee for our operating company','expense|profit or loss','deductible|allowable']
]) add('mixed','Singapore trading company, YA 2025. Explain the book treatment and corporate tax deductibility of '+q+'. No journal needed.',{books,tax});
for(const [q,books,tax] of [
 ['an ordinary local consulting service completed today','revenue|income','output (?:tax|gst)|standard.rated'],
 ['a documented export of goods that meets all zero-rating conditions, control transferred','revenue|income','zero.rated|0%'],
 ['an exempt local residential rental with no furniture','rental income|lease income','exempt'],
 ['a refundable security deposit paid to a vendor, unrelated to any supply','asset|receivable','no (?:input )?(?:gst|tax)|outside the scope|out.of.scope'],
 ['a local purchase of trading inventory with fully recoverable input GST','inventory|inventories','input (?:gst|tax)'],
 ['the sale of a used office desk locally for cash, above carrying amount','gain|derecogni','output (?:gst|tax)|standard.rated'],
 ['servicing of our S-plate private car, no exceptions apply','expense|profit or loss','blocked|not claimable|cannot claim|not recoverable|disallow']
]) add('mixed','We are GST registered in Singapore. Explain the accounting treatment and GST consequences of '+q+' in May 2025.',{books,tax});
for(const [service,net,gst] of [
 ['translation',340,30.60],['web hosting',880,79.20],['photography',1230,110.70],['printing',470,42.30],
 ['bookkeeping',1720,154.80],['training',2640,237.60],['design',615,55.35],['cleaning',925,83.25]
]) add('mixed','Singapore GST-registered supplier, standard-rated local '+service+' service. Performance, invoice and bank payment all on 12 May 2025. The price is SGD '+net+' excluding GST. Explain the revenue treatment and calculate output GST and total collected.',{books:'revenue|income',tax:'output (?:tax|gst)|gst payable|9%',amounts:[gst,Math.round((net+gst)*100)/100]});
for(const [q,missing] of [
 ['A transfer for $912 appeared. I cannot tell whether money went in or out.','direction|incoming|outgoing|received|paid|inflow|outflow'],
 ['Settled the electrician’s invoice in full by bank. No value supplied.','amount|value|how much'],
 ['Bought $370 in office materials. No information on how we settled it.','payment|cash|credit|bank|paid'],
 ['$825 arrived in the bank from someone I cannot identify. What was it for?','source|purpose|reason|relate|represent|received|customer|loan'],
 ['We paid $285 from the till. The receipt description is missing.','purpose|nature|what|expense|account'],
 ['Invoice says $625 and $652 as alternative totals. I do not know which one is valid.','amount|total|which|correct|confirm'],
 ['Calculate monthly straight-line depreciation on our $12,000 van. Zero residual value. Useful life unknown.','useful life|months|years|period'],
 ['Depreciate our new press over four years with no residual amount. Purchase price missing.','cost|price|amount|value'],
 ['We sold a truck for $2,700 cash. Book value and original cost are unavailable. Calculate disposal gain.','carrying|book value|cost|accumulated'],
 ['Our inventory count found a shortage of 12 identical units. Cost per unit unknown.','unit cost|cost|value|amount'],
 ['We received a bank loan of $20,000. Only record the first interest accrual. No rate or dates supplied.','rate|interest period|date'],
 ['The company paid a $710 instalment from its bank. It combines principal and interest but no split is available.','split|breakdown|principal|interest portion'],
 ['Sold stock on credit. Selling price and cost have yet to be supplied.','price|cost|amount'],
 ['The bank shows either a $71 fee or a $17 fee. Neither is confirmed.','confirm|which|amount'],
 ['We have an unpaid supplier invoice. Its currency and amount are unknown.','amount|currency|value'],
 ['An employee paid a business cost personally. We have no description or amount.','amount|expense|nature|cost'],
 ['We received a bank notice of a reversal, but cannot locate the original entry or amount.','original|amount|revers'],
 ['Recognise this month’s share of annual insurance. Both premium and dates are missing.','premium|amount|period|date'],
 ['We received a $6,400 cheque. It might be share capital or a director loan. No paperwork yet.','capital|loan|nature|purpose'],
 ['A customer paid us $835 into the bank. I cannot tell if it settles an invoice or is an advance.','invoice|advance|receivable|purpose'],
 ['Record the loss on a scrapped computer. Neither cost nor accumulated depreciation is known.','carrying|cost|accumulated|book value'],
 ['A customer returned some goods from last month. No selling prices, quantities or costs supplied.','amount|price|quantit|cost'],
 ['We exchanged USD for SGD. The bank has not supplied either amount or rate.','amount|rate|how much'],
 ['Allocate $1,430 of rent between two departments. The allocation basis is missing.','split|basis|ratio|allocation|percentage'],
 ['Please accrue overtime for our assistant. Neither the hourly rate nor the hours are provided.','hours|rate|amount']
]) add('ambiguous',q+' Prepare the journal only if sufficient facts exist. Otherwise ask what is missing.',{missing});

for(const [setup,from,to,dr,cr] of [
 ['Paid # by bank for routine equipment maintenance.',326,362,'expense','bank'],
 ['A bank service charge of # was debited.',28,28.75,'expense','bank'],
 ['Received # of bank interest in our business bank account, none accrued.',103,130,'bank','income'],
 ['Settled # of existing trade payables by bank.',745,754,'payable','bank'],
 ['Collected # of an existing customer receivable in cash.',816,681,'cash','receivable'],
 ['Banked # received as a new loan from a director.',2700,2070,'bank','loan'],
 ['Purchased # of trading inventory on credit under the perpetual system.',635,653,'inventory','payable'],
 ['Used petty cash to pay # for postage.',23.45,32.54,'expense','cash'],
 ['Paid # by bank for unexpired insurance starting next month.',1270,1720,'prepaid','bank'],
 ['Accrued # for electricity consumed but not yet paid.',317,371,'expense','payable'],
 ['Bank received # for consultancy completed today, no prior receivable.',934,943,'bank','income'],
 ['Converted # of existing customer advances into revenue upon completion.',281,218,'advance','income'],
 ['Paid # by bank for a machine capitalised today.',7600,7060,'equipment','bank'],
 ['Paid a refundable rental deposit of # from our bank.',2140,2410,'depositHeld','bank'],
 ['Moved # from cash on hand to the bank.',520,502,'bank','cash'],
 ['Completed a consultancy project and invoiced # on credit.',1640,1460,'receivable','income'],
 ['Received # into the bank as an advance for next month’s service.',690,609,'bank','advance'],
 ['Paid # by bank as principal only on the company loan.',1290,1920,'loan','bank'],
 ['Issued shares for # deposited to the company bank account.',5800,8500,'bank','capital'],
 ['Paid # by bank for cleaning already performed, no prior accrual.',224,244,'expense','bank'],
 ['Received # from a customer by bank against an outstanding trade receivable.',941,914,'bank','receivable'],
 ['Paid a # supplier balance by bank.',421,412,'payable','bank'],
 ['The bank deducted # as a monthly bank fee.',19,19.95,'expense','bank'],
 ['Settled # in cash for a routine repair carried out today.',152,125,'expense','cash'],
 ['Received # cash for a service completed immediately.',852,825,'cash','income']
]) add('correction','Correction to the previous entry: the actual amount was SGD '+to+'. Replace the original amount and show only the corrected journal. No second transaction.',[[dr,cr,to]],setup.replace('#','SGD '+from)+book);
export default cases;
