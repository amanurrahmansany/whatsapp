<footer class="app-footer">
  <span>&copy; <span id="copyrightYear">{{ now('Asia/Dhaka')->year }}</span> {{ $appName }}. All Rights Reserved.</span>
  <span>Developed by <a href="https://amanurrahmansany.github.io/Port/" target="_blank" rel="noopener noreferrer">AR Sany</a></span>
</footer>
<script>
  document.getElementById('copyrightYear').textContent = new Intl.DateTimeFormat('en', {
    year: 'numeric', timeZone: 'Asia/Dhaka'
  }).format(new Date());
</script>
