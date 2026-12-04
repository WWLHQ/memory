/* 超忆效果图 v3 · 共享外壳脚本：主题切换 + 侧栏高亮 + 轻量交互（不影响程序） */
(function(){
  // 主题
  var KEY='cy-theme-v3';
  var saved=null;
  try{saved=localStorage.getItem(KEY)}catch{}
  if(saved==='light'||saved==='dark'||saved==='system')document.documentElement.setAttribute('data-theme',saved);
  else document.documentElement.setAttribute('data-theme','light');
  function mark(){
    var cur=document.documentElement.getAttribute('data-theme')||'light';
    document.querySelectorAll('.theme button').forEach(function(b){
      b.classList.toggle('on',b.getAttribute('data-set')===cur);
    });
  }
  mark();
  document.querySelectorAll('.theme button').forEach(function(b){
    b.addEventListener('click',function(){
      var v=b.getAttribute('data-set');
      document.documentElement.setAttribute('data-theme',v);
      try{localStorage.setItem(KEY,v)}catch{}
      mark();
    });
  });

  // 侧栏/按钮：可点元素给个轻提示，效果图不接真实后端
  document.querySelectorAll('[data-noop]').forEach(function(el){
    el.addEventListener('click',function(e){e.preventDefault();});
  });

  // 标签切换（同一 .tabs 容器内）
  document.querySelectorAll('.tabs').forEach(function(group){
    group.querySelectorAll('.tab').forEach(function(t){
      t.addEventListener('click',function(){
        group.querySelectorAll('.tab').forEach(function(x){x.classList.remove('on')});
        t.classList.add('on');
        var target=t.getAttribute('data-target');
        if(target){
          var scope=t.closest('.box')||document;
          scope.querySelectorAll('.tabpane').forEach(function(p){p.style.display='none'});
          var pane=document.getElementById(target);
          if(pane)pane.style.display='';
        }
      });
    });
  });

  // 开关联动显示值
  document.querySelectorAll('.switch input').forEach(function(i){
    i.addEventListener('change',function(){
      var out=i.getAttribute('data-out');
      if(out){var el=document.getElementById(out);if(el)el.textContent=i.checked?'已开启':'已关闭';}
    });
  });

  // 表格行选中
  document.querySelectorAll('table.t tbody tr').forEach(function(tr){
    tr.addEventListener('click',function(){
      tr.closest('table').querySelectorAll('tr').forEach(function(r){r.classList.remove('sel')});
      tr.classList.add('sel');
    });
  });
})();
