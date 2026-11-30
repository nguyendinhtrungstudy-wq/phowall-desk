const topics = [
  {
    match:/\b(?:cpi|pce)\b|lạm phát|giá tiêu dùng/i,
    points:[
      'Đọc số theo tháng và theo năm cùng nhau để xem áp lực giá mới đang tăng hay hạ. Khi có số liệu lõi, đối chiếu với chỉ số chung để xem thực phẩm và năng lượng giải thích được bao nhiêu biến động.',
      'Phản ứng của thị trường thường gắn với mức bất ngờ so với dự báo. So sánh số công bố với kỳ vọng và theo dõi lợi suất Kho bạc Mỹ trước khi diễn giải phản ứng của cổ phiếu.',
    ],
  },
  {
    match:/\bfed\b|fomc|lãi suất|dự trữ liên bang|ngân hàng trung ương/i,
    points:[
      'Tách quyết định lãi suất trong kỳ này khỏi tín hiệu về những kỳ tiếp theo. Một quyết định đã được thị trường dự đoán vẫn có thể đi kèm thay đổi đáng kể trong cách nhà đầu tư định giá các cuộc họp sau.',
      'Để đọc phản ứng, đối chiếu lợi suất trái phiếu Mỹ kỳ hạn hai năm và mức kỳ vọng lãi suất trước thông báo. Hai chỉ báo này giúp phân biệt thay đổi trong kỳ vọng chính sách với biến động riêng của một cổ phiếu.',
    ],
  },
  {
    match:/việc làm|lao động|thất nghiệp|\bpayrolls\b|\bjolts\b/i,
    points:[
      'Đọc mức tuyển dụng cùng tỷ lệ thất nghiệp và tăng trưởng tiền lương. Các chỉ tiêu phản ánh những mặt khác nhau của thị trường lao động, nên một con số đơn lẻ có thể chưa nói hết sức khỏe của nền kinh tế.',
      'Kiểm tra phần điều chỉnh số liệu các tháng trước. Nếu cả số mới và số điều chỉnh cùng đi một hướng, đó là cơ sở tốt hơn để đánh giá xu hướng tuyển dụng.',
    ],
  },
  {
    match:/\b(?:brent|wti|opec)\b|dầu thô|hormuz|giá dầu|tàu chở dầu/i,
    points:[
      'Với thị trường dầu, cần xác định tin ảnh hưởng tới nguồn cung vật chất, chi phí vận chuyển hay chủ yếu tới kỳ vọng. Một sự kiện vận tải chỉ chuyển thành thiếu cung khi lượng giao hàng thực tế giảm mà các tuyến thay thế và tồn kho không bù đủ.',
      'Có thể đối chiếu giá Brent giao gần với các kỳ hạn xa, rồi kiểm tra số liệu tồn kho hoặc lưu lượng khi nguồn công bố. Đó là cách xem thị trường đang phản ứng với rủi ro tức thời hay với thiếu hụt kéo dài.',
    ],
  },
  {
    match:/\bgdp\b|tổng sản phẩm quốc nội|tăng trưởng kinh tế|chi tiêu cá nhân/i,
    points:[
      'Xem phần đóng góp của tiêu dùng, đầu tư, tồn kho và thương mại. Hai quý có cùng tốc độ tăng trưởng GDP vẫn có thể kể những câu chuyện rất khác nhau về sức cầu thực tế.',
      'Ưu tiên so sánh cùng cách đo, chẳng hạn số đã điều chỉnh theo năm hoặc số so với quý trước. Với ước tính sơ bộ, theo dõi các lần cập nhật vì cấu phần có thể được điều chỉnh.',
    ],
  },
  {
    match:/doanh thu|lợi nhuận|báo cáo tài chính|lợi nhuận trên mỗi cổ|\beps\b|\bearnings\b/i,
    points:[
      'Để xem kết quả có bền, hãy đối chiếu tốc độ tăng doanh thu với biên lợi nhuận và dòng tiền kinh doanh. Lợi nhuận tăng nhờ doanh số hoặc biên tốt lên mang ý nghĩa khác với mức tăng do một khoản mục chỉ phát sinh một lần.',
      'Đặt kết quả cạnh cùng kỳ và kỳ vọng trước ngày công bố. Với diễn biến giá sau báo cáo, phần dự báo của ban lãnh đạo có thể quan trọng hơn số liệu của quý đã qua.',
    ],
  },
  {
    match:/thuế quan|cấm vận|trừng phạt|quân sự|xung đột|tấn công|đàm phán|chiến tranh/i,
    points:[
      'Tách diễn biến đã được xác nhận khỏi các phát biểu và cáo buộc. Để đánh giá hệ quả với doanh nghiệp, cần xác định bên nào bị tác động, qua kênh doanh thu, nguồn hàng, vận tải hay chi phí.',
      'Mốc tiếp theo có ý nghĩa là quyết định chính thức hoặc thay đổi thực tế trong chuỗi cung ứng. Tin ban đầu có thể thay đổi cách thị trường nhìn nhận rủi ro trước khi có bằng chứng về tác động lên lợi nhuận.',
    ],
  },
  {
    match:/bán dẫn|trí tuệ nhân tạo|chip|trung tâm dữ liệu|\bai\b/i,
    points:[
      'Trong nhóm công nghệ, hãy phân biệt công bố về sản phẩm, hợp đồng hoặc công suất với số tiền doanh nghiệp có thể ghi nhận. Để đánh giá tác động tài chính, cần có thêm quy mô triển khai, thời điểm bàn giao và chi phí liên quan.',
      'Theo dõi liệu kỳ vọng mới có dẫn đến thay đổi trong dự báo doanh thu, biên lợi nhuận hoặc đầu tư vốn. Đó là những dữ liệu có thể kiểm chứng khi doanh nghiệp công bố báo cáo tiếp theo.',
    ],
  },
];

export function analysisContext(title,description,{official=false}={}) {
  const topic = topics.find(item=>item.match.test(title)) || (description ? topics.find(item=>item.match.test(description)) : null);
  if (!topic && !description && !official) return [];
  const context = topic?.points || [
    'Để đánh giá mức độ quan trọng, xác định quyết định nào đã được công bố, thời điểm áp dụng và các doanh nghiệp hoặc nhóm ngành chịu tác động trực tiếp.',
    'Trước khi suy ra tác động đến giá cổ phiếu, đối chiếu thông tin với công bố chính thức hoặc với báo cáo tài chính kế tiếp. Phản ứng giá ngay sau bản tin có thể phản ánh thay đổi kỳ vọng.',
  ];
  return context;
}
