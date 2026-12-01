// Product overlap determines these research groups. Diversified peers are labeled in the UI.
export const companyGroups = [
  {name:'Chip tăng tốc và hạ tầng AI',symbols:['NVDA','AMD','AVGO','INTC','MRVL'],
   profiles:{
     NVDA:['GPU và hệ thống tăng tốc, phần mềm CUDA, kết nối trung tâm dữ liệu và đồ họa gaming.','Theo dõi khả năng mở rộng cụm GPU, doanh thu Data Center, chi tiêu của hyperscaler và biên gộp.','CUDA và hệ sinh thái triển khai là lợi thế cần đối chiếu với chi phí chuyển đổi. ASIC nội bộ và chip cạnh tranh có thể giảm nhu cầu GPU thương mại.'],
     AMD:['CPU máy chủ và máy tính cá nhân, GPU trung tâm dữ liệu, gaming và chip nhúng.','Theo dõi doanh thu Data Center, lượng GPU Instinct bán ra và biên hoạt động.','Cạnh tranh bằng CPU, GPU và tích hợp hệ thống. Mức độ trưởng thành của phần mềm triển khai AI là biến số khi so với NVIDIA.'],
   }},
  {name:'Đám mây công cộng',symbols:['MSFT','AMZN','GOOGL','ORCL'],
   profiles:{
     MSFT:['Doanh thu từ phần mềm doanh nghiệp theo thuê bao, Azure, Windows, gaming và quảng cáo.','Theo dõi tăng trưởng Azure, doanh thu Microsoft 365, capex trung tâm dữ liệu và khả năng chuyển nhu cầu AI thành doanh thu.','Phân phối qua phần mềm doanh nghiệp và hệ sinh thái Azure. AWS và Google Cloud cạnh tranh trực tiếp ở hạ tầng đám mây.'],
     AMZN:['Bán lẻ trực tuyến, phí dịch vụ người bán, quảng cáo, thuê bao và hạ tầng AWS.','Theo dõi tăng trưởng AWS và quảng cáo, biên bán lẻ, capex và dòng tiền tự do.','Mạng lưới logistics và AWS hỗ trợ quy mô. Các đối thủ trong bảng so sánh chủ yếu cạnh tranh với AWS.'],
     GOOGL:['Quảng cáo tìm kiếm và YouTube, Google Cloud, thuê bao và phần cứng.','Theo dõi tăng trưởng tìm kiếm, doanh thu Cloud, chi phí thu hút lưu lượng và capex AI.','Phân phối qua Search, Android và YouTube. Cạnh tranh ở AI, Cloud và quảng cáo có tác động khác nhau đến từng mảng.'],
   }},
  {name:'Quảng cáo kỹ thuật số',symbols:['META','GOOGL','SNAP','PINS','TTD'],
   profiles:{META:['Quảng cáo trên Facebook, Instagram và các ứng dụng khác là nguồn doanh thu chính. Reality Labs phát triển phần cứng và phần mềm thực tế ảo.','Theo dõi lượt hiển thị quảng cáo, giá bình quân mỗi quảng cáo, chi tiêu AI và lỗ Reality Labs.','Mạng lưới người dùng và dữ liệu quảng cáo hỗ trợ phân phối. YouTube, Snap và Pinterest cạnh tranh về thời gian sử dụng và ngân sách quảng cáo.']}},
  {name:'Thiết bị và nền tảng tiêu dùng',symbols:['AAPL','GOOGL','SONY','HPQ','DELL'],
   profiles:{AAPL:['Thiết bị iPhone, Mac, iPad và thiết bị đeo cùng dịch vụ App Store, thuê bao và bảo hành.','Theo dõi doanh thu iPhone và Dịch vụ, biên gộp từng nhóm và doanh thu theo vùng.','Thiết bị và dịch vụ tạo chi phí chuyển đổi. Các mã so sánh trùng từng mảng phần cứng hoặc hệ điều hành.']}},
  {name:'Ô tô và xe điện',symbols:['TSLA','GM','F','RIVN','LCID'],
   profiles:{TSLA:['Bán và cho thuê xe điện, lưu trữ năng lượng và dịch vụ liên quan.','Theo dõi số xe bàn giao, giá bán bình quân, biên ô tô, dòng tiền tự do và triển khai lưu trữ năng lượng.','Tesla cạnh tranh ở xe điện và phần mềm xe. GM và Ford có cơ cấu doanh thu khác vì vẫn bán xe động cơ đốt trong.']}},
  {name:'Ngân hàng đa ngành Mỹ',symbols:['JPM','BAC','WFC','C','USB'],financial:true},
  {name:'Mạng thanh toán',symbols:['V','MA','AXP','PYPL','FI'],financial:true},
  {name:'Bán dẫn đúc thuê',symbols:['TSM','GFS','INTC','UMC']},
  {name:'Bán lẻ quy mô lớn',symbols:['WMT','COST','TGT','KR','BJ']},
  {name:'Dầu khí tích hợp',symbols:['XOM','CVX','SHEL','BP','TTE']},
  {name:'Phần mềm quản trị và CRM',symbols:['CRM','NOW','ORCL','SAP','WDAY']},
];

export const companyRisks = {
  NVDA: [
    ['Chi tiêu của khách hàng lớn','Các nhà vận hành đám mây hoãn hoặc thu hẹp đầu tư AI.','Đơn hàng GPU và hệ thống trung tâm dữ liệu có thể giảm.','Theo dõi capex của khách hàng, tăng trưởng Data Center và khoản phải thu.'],
    ['Cam kết chuỗi cung ứng','Nhu cầu thấp hơn cam kết mua linh kiện hoặc năng lực sản xuất.','Tồn kho, chi phí dự phòng và dòng tiền có thể chịu sức ép.','Theo dõi tồn kho, cam kết mua hàng, biên gộp và FCF.'],
    ['ASIC của khách hàng và GPU cạnh tranh','Khách hàng chuyển nhiều khối lượng tính toán sang chip tự thiết kế hoặc chip của đối thủ.','Thị phần và quyền định giá GPU có thể giảm.','Theo dõi hợp đồng hạ tầng, chi phí cho mỗi tác vụ và doanh thu AI của đối thủ.'],
    ['Chu kỳ vốn và năng lượng','Lợi suất hoặc chi phí vận hành trung tâm dữ liệu tăng, hoặc nguồn điện chậm cấp.','Việc triển khai cụm máy có thể chậm và mức định giá có thể giảm.','Theo dõi lợi suất Mỹ, hướng dẫn capex và mốc đưa trung tâm dữ liệu vào vận hành.'],
    ['Hạn chế xuất khẩu','Quy định cấp phép chip thay đổi tại các thị trường lớn.','Doanh thu có thể giảm hoặc hàng tồn kho cần ghi giảm.','Theo dõi công bố SEC, hướng dẫn xuất khẩu và chi phí liên quan trong báo cáo.'],
  ],
};

export function comparablesFor(symbol) {
  return companyGroups.find(group=>group.profiles?.[symbol]) || companyGroups.find(group=>group.symbols.includes(symbol));
}
