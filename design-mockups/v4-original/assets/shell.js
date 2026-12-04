/* 三主题切换 + 交互反馈（仅效果图） */
(function(){
  var KEY='cy-theme-v4';
  var saved=null;
  try{saved=localStorage.getItem(KEY)}catch{}
  var t=(saved==='light'||saved==='dark'||saved==='system')?saved:'light';
  document.documentElement.setAttribute('data-theme',t);
  function mark(){
    document.querySelectorAll('.theme button').forEach(function(b){
      b.classList.toggle('on',b.getAttribute('data-set')===t);
    });
  }
  mark();
  document.querySelectorAll('.theme button').forEach(function(b){
    b.addEventListener('click',function(){
      t=b.getAttribute('data-set');
      document.documentElement.setAttribute('data-theme',t);
      try{localStorage.setItem(KEY,t)}catch{}
      mark();
    });
  });
  // 导航树选中
  document.querySelectorAll('.nav-item,.tab').forEach(function(el){
    el.addEventListener('click',function(e){
      e.preventDefault();
      var group=el.closest('.nav-tree,.tabs');
      if(group){group.querySelectorAll('.sel').forEach(function(x){x.classList.remove('sel')});el.classList.add('sel')}
    });
  });
  // Ribbon 标签页切换
  document.querySelectorAll('.rib-tab').forEach(function(b){
    b.addEventListener('click',function(){
      var p=b.closest('.ribbon-tabs');
      p.querySelectorAll('.rib-tab').forEach(function(x){x.classList.remove('active')});
      b.classList.add('active');
    });
  });
  // 底部面板标签切换
  document.querySelectorAll('.panel-tab').forEach(function(b){
    b.addEventListener('click',function(){
      var p=b.closest('.panel-tabs');
      p.querySelectorAll('.panel-tab').forEach(function(x){x.classList.remove('active')});
      b.classList.add('active');
    });
  });
})();
