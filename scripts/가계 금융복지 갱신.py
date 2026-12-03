"""Read official household survey originals; preserve workbooks and emit typed JSON/CSV."""
import argparse,csv,json,re,hashlib,zipfile,datetime
from pathlib import Path
from decimal import Decimal,ROUND_HALF_UP
from xml.etree import ElementTree as ET
from openpyxl import load_workbook
import pypdfium2 as pdfium
from pypdf import PdfReader

def main():
 p=argparse.ArgumentParser();p.add_argument('--input-dir',type=Path,required=True);p.add_argument('--output-dir',type=Path,required=True);a=p.parse_args();d=a.input_dir;out=a.output_dir;out.mkdir(parents=True,exist_ok=True)
 w=load_workbook(d/'appendix.xlsx',read_only=True,data_only=True)
 ns={'s':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'};z=zipfile.ZipFile(d/'appendix.xlsx');rawmaps={i:{c.attrib['r']:c.find('s:v',ns).text for c in ET.fromstring(z.read(f'xl/worksheets/sheet{i}.xml')).findall('.//s:c',ns) if c.find('s:v',ns) is not None} for i in [1,4]}
 hz=zipfile.ZipFile(d/'report.hwpx');he=ET.fromstring(hz.read('Contents/section1.xml'));hns={'p':'http://www.hancom.co.kr/hwpml/2011/paragraph'};ht=he.findall('.//p:tbl',hns)
 def hrow(t,r):
  row=ht[t].findall('./p:tr',hns)[r];v=[''.join(c.itertext()).strip() for c in row.findall('./p:tc',hns)]
  return [Decimal(re.sub(',','',x)) for x in v if re.fullmatch(r'-?[\d,]+(?:\.\d+)?',x)]
 hr={('main',0):hrow(33,1),('main',1):hrow(33,2),('assets',0):hrow(46,3),('assets',1):hrow(46,4),('debt',0):hrow(66,2),('debt',1):hrow(66,3),('holding',0):hrow(69,2),('holding',1):hrow(69,3),('ratio',0):hrow(92,1),('ratio',1):hrow(92,2),('distribution',0):hrow(30,2),('distribution',1):hrow(30,3)}
 spec=[
 ('assets','가구 평균 자산','만원/가구','stock','I10','J10',0,'main',11),
 ('financialAssets','가구 평균 금융자산','만원/가구','stock','O10','P10',1,'assets',14),
 ('realAssets','가구 평균 실물자산','만원/가구','stock','AM10','AN10',4,'assets',14),
 ('debts','가구 평균 부채','만원/가구','stock','BQ10','BR10',1,'main',11),
 ('financialDebts','가구 평균 금융부채','만원/가구','stock','BW10','BX10',1,'debt',21),
 ('leaseDepositsReceived','가구 평균 임대보증금 부채','만원/가구','stock','DA10','DB10',6,'debt',21),
 ('netAssets','가구 평균 순자산','만원/가구','stock','DG10','DH10',2,'main',11),
 ('income','가구 평균 소득','만원/가구','flow','DM10','DN10',3,'main',11),
 ('nonConsumption','가구 평균 비소비지출','만원/가구','flow','DQ10','DR10',4,'main',11),
 ('disposableIncome','가구 평균 처분가능소득','만원/가구','flow','DU10','DV10',5,'main',11),
 ('debtHoldingRate','부채 보유가구 비율','%','stock','BS10','BT10',0,'holding',22),
 ('debtsToAssets','전체가구 자산 대비 부채 비율','%','stock','EC10','ED10',6,'ratio',30),
 ('gini','균등화 처분가능소득 지니계수','계수','distribution','E7','F7',0,'distribution',10),
 ('quintileRatio','균등화 처분가능소득 5분위배율','배','distribution','E8','F8',1,'distribution',10),
 ('povertyRate','상대적 빈곤율 · 전체','%','distribution','E44','F44',2,'distribution',10),
 ('retiredPovertyRate','상대적 빈곤율 · 66세 이상','%','distribution','Q44','R44',3,'distribution',10)]
 pdf=pdfium.PdfDocument(d/'report.pdf');pages={i:pdf[i-1].get_textpage().get_text_range() for i in [2,10,11,14,21,22,30]};metrics=[];independent=0
 for key,label,unit,basis,prev,cur,hi,group,page in spec:
  si=4 if basis=='distribution' else 1;sheet=w.worksheets[si-1];precision=3 if key=='gini' else 2 if key=='quintileRatio' else 1 if unit=='%' else 0;values=[]
  for n,cell in enumerate([prev,cur]):
   typed=sheet[cell].value;assert isinstance(typed,(int,float)),(key,cell,typed);raw=Decimal(rawmaps[si][cell]);assert abs(raw-Decimal(str(typed)))<Decimal('0.00000001')
   value=raw.quantize(Decimal(10)**-precision,rounding=ROUND_HALF_UP);hv=hr[(group,n)][hi];assert value==hv,(key,n,value,hv,hr[(group,n)])
   shown=f'{value:,.{precision}f}';assert re.search(r'(?<![\d.,])'+re.escape(shown)+r'(?![\d.,])',pages[page]),(key,shown,page)
   values.append({'surveyYear':2025+n,'period':f'{2025+n}-03-31' if basis=='stock' else str(2024+n),'value':float(value) if precision else int(value),'raw':str(raw),'xlsx':{'sheet':sheet.title,'cell':cell},'hwpx':{'section':'Contents/section1.xml','table':{'main':33,'assets':46,'debt':66,'holding':69,'ratio':92,'distribution':30}[group],'row':{'main':1,'assets':3,'debt':2,'holding':2,'ratio':1,'distribution':2}[group]+n,'numericColumn':hi},'pdfPhysicalPage':page,'pdfPrintedPage':page-6});independent+=1
  metrics.append({'id':key,'label':label,'unit':unit,'basis':basis,'precision':precision,'denominator':'전국 전체가구' if basis in ['stock','flow'] else '균등화 처분가능소득의 개인 분포 · 중위소득 50% 빈곤선','values':values})
 by={x['id']:x for x in metrics};checks=[]
 for n in [0,1]:
  r=lambda k:Decimal(by[k]['values'][n]['raw']);v=lambda k:Decimal(str(by[k]['values'][n]['value']))
  for name,lhs,rhs in [('financial_plus_real_assets',r('financialAssets')+r('realAssets'),r('assets')),('financial_debt_plus_lease',r('financialDebts')+r('leaseDepositsReceived'),r('debts')),('net_assets',r('assets')-r('debts'),r('netAssets')),('disposable_income',r('income')-r('nonConsumption'),r('disposableIncome'))]:
   residual=lhs-rhs;assert abs(residual)<Decimal('0.00001'),(name,residual);checks.append({'surveyYear':2025+n,'identity':name,'rawResidualInTenThousandKRW':str(residual),'status':'passed'})
  assert (r('debts')/r('assets')*100).quantize(Decimal('.1'),rounding=ROUND_HALF_UP)==v('debtsToAssets')
  checks.append({'surveyYear':2025+n,'identity':'rounded_income_minus_nonconsumption','displayedCalculation':str(v('income')-v('nonConsumption')),'publishedDisposableIncome':str(v('disposableIncome')),'residualInTenThousandKRW':str(v('income')-v('nonConsumption')-v('disposableIncome')),'reason':'Independent rounding; unrounded workbook values reconcile'})
 sources=json.loads((d/'sources.json').read_text(encoding='utf-8'));meta=PdfReader(d/'report.pdf').metadata;now=datetime.datetime.now(datetime.timezone.utc).isoformat();result={'schemaVersion':1,'surveyVersion':'2026','publishedOn':'2026-12-03','assetsDebtsAsOf':'2026-03-31','incomePeriod':{'from':'2025-01-01','through':'2025-12-31'},'collectedAt':max(s['collectedAt'] for s in sources),'generatedAt':now,'checkedAt':now,'sourceFileMetadata':{str(k):str(v) for k,v in meta.items() if str(k) in ['/CreationDate','/ModDate']},'metrics':metrics,'validation':{'metrics':16,'observations':independent,'pdfHwpxXlsxAndOoxmlMatched':independent,'identities':checks,'sourceWorkbookModified':False},'sources':sources}
 result['scope']=['전국 전체가구의 평균·보유율과 균등화 처분가능소득의 개인 분포 지표를 구분','자산·부채는 2026-03-31, 소득·지출·분배는 2025년 연간. 9·10월 통계가 아님','표본조사·명목금액이며 금융기관 집계·신용정보 보조지표와 포괄범위가 다름','지역·차주·금융기관 연결이나 인과·정책효과는 검증하지 않음']
 (out/'household-data.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
 with (out/'가계 금융복지_20261203.csv').open('w',encoding='utf-8-sig',newline='') as f:
  writer=csv.writer(f);writer.writerow(['metric','label','survey_year','reference_period','value','unit','basis','xlsx_sheet','xlsx_cell','raw_value','pdf_physical_page'])
  for m in metrics:
   for x in m['values']:writer.writerow([m['id'],m['label'],x['surveyYear'],x['period'],x['value'],m['unit'],m['basis'],x['xlsx']['sheet'],x['xlsx']['cell'],x['raw'],x['pdfPhysicalPage']])
 print(json.dumps({'metrics':16,'matchedValues':independent,'checks':checks,'latest':{k:x['values'][1]['value'] for k,x in by.items()}},ensure_ascii=False))
if __name__=='__main__':main()
