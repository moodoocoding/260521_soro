// Only the browser sees the original workbook. Terminate this worker after one file.
importScripts("./sheetjs/xlsx.full.min.js");
self.onmessage = async ({data:file}) => {
  const fail = message => self.postMessage({error:message});
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let book;
    if (/\.csv$/i.test(file.name)) {
      let text;
      try { text = new TextDecoder("utf-8",{fatal:true}).decode(bytes); }
      catch { text = new TextDecoder("euc-kr",{fatal:true}).decode(bytes); }
      book = XLSX.read(text,{type:"string",raw:true, sheetRows:5001});
    } else {
      book = XLSX.read(bytes,{type:"array",sheetRows:5001,cellHTML:false,cellFormula:true,bookVBA:false});
    }
    const sheets = [];
    let cells = 0;
    for (const [i,name] of book.SheetNames.entries()) {
      const sheet = book.Sheets[name];
      if (book.Workbook?.Sheets?.[i]?.Hidden || !sheet?.["!ref"]) continue;
      const bounds = XLSX.utils.decode_range(sheet["!fullref"] || sheet["!ref"]);
      const {r,c} = bounds.e;
      if (r >= 5000 || c >= 150 || (cells += (r+1)*(c+1)) > 1500000)
        return fail("범위가 너무 큽니다. 명단 시트의 빈 행과 열을 정리해 주세요. 시트당 5,000행, 150열까지 읽습니다.");
      // Keep absolute coordinates, empty lines and missing formula results for reliable error reports.
      const rows = Array.from({length:r+1},()=>[]);
      for (const key of Object.keys(sheet)) {
        if (key.startsWith("!")) continue;
        const cell = sheet[key], pos = XLSX.utils.decode_cell(key);
        if (pos.r > r || pos.c > c) continue;
        const value = cell.t === "e" || (cell.f && cell.v == null) ? "#계산오류" : cell.v;
        if (value != null && value !== "") rows[pos.r][pos.c] = String(value);
      }
      for (const merge of sheet["!merges"] || []) {
        if (merge.s.r >= 30 || merge.s.r !== merge.e.r || merge.e.c > c) continue;
        const row = rows[merge.s.r];
        const value = row?.[merge.s.c];
        if (value && /학년도|기존|이전|진급|배정|작년|올해|내년|신학|신반|구반|종전|현재/.test(value))
          for(let j=merge.s.c+1;j<=merge.e.c;j++) row[j] ??= value;
      }
      if (rows.some(row=>row.length)) sheets.push({name,rows});
    }
    if (!sheets.length) return fail("표가 비어 있습니다. 열 제목과 학생 명단을 확인하세요.");
    self.postMessage({sheets});
  } catch {
    fail("엑셀을 읽지 못했습니다. 암호를 해제하고 XLSX 또는 CSV로 다시 저장해 주세요.");
  }
};
